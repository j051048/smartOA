<script setup lang="ts">
import { computed, h, onMounted, ref, watch } from 'vue'
import { ElButton, ElDrawer, ElMessage, ElMessageBox } from 'element-plus'
import { History, ListChecks, Plus, RefreshCw, Trash2 } from '@lucide/vue'
import PolicyReminders from './PolicyReminders.vue'
import PolicyBatch from './PolicyBatch.vue'
import PolicyImpactView from './PolicyImpact.vue'
import { ApiError, errorText, request, sessionGeneration } from './api'
import { localTime } from './office'
import { categories, formatAmount, quantityText, type Category } from './reimbursement'
import {
  addMaterial, applications, categoryKeys, editPolicy, formalTemplate, pickMaterial, presets, purchaseTemplate,
  removeBand, setCondition, splitLast, startCents, validatePolicy, validImpact,
  type Band, type Editor, type Policy, type PolicyImpact,
} from './policies'

const path = 'admin/material-policies'
const history = ref<Policy[]>([])
const active = computed(() => history.value[0])
const selected = ref<Policy>()
const viewing = ref(false)
const category = ref<Category>('procurement')
const editor = ref<Editor>()
const bands = computed(() => editor.value?.bands[category.value] ?? [])
const total = computed(() => editor.value ? Object.values(editor.value.bands).flat().length : 0)
const confirmedCount = computed(() => editor.value ? Object.values(editor.value.bands).flat().filter(b => b.confirmed).length : 0)
const validation = computed(() => editor.value && validatePolicy(editor.value))
const loading = ref(false)
const saving = ref(false)
const stale = ref(false)
const failure = ref('')
const dirty = computed(() => !!editor.value && JSON.stringify(editor.value) !== JSON.stringify(editPolicy(active.value)))
const batching = ref(false)
const undo = ref<Editor>()
const fingerprint = computed(() => JSON.stringify(editor.value))
watch(fingerprint, () => { undo.value = undefined }, { flush: 'sync' })
function applyBatch(next: Editor, count: number) {
  if (loading.value || saving.value || stale.value || !batching.value) return
  const before = editor.value
  editor.value = next
  undo.value = before
  batching.value = false
  ElMessage.success('草稿已更新 ' + count + ' 档，发布后生效。')
}
function undoBatch() {
  if (!undo.value || saving.value || stale.value) return
  editor.value = undo.value
  undo.value = undefined
}

async function canLeave() {
  if (saving.value) return false
  if (!dirty.value) return true
  return !!await ElMessageBox.confirm('未发布的材料规则会丢失。', '放弃修改？', {
    confirmButtonText: '放弃修改', cancelButtonText: '继续编辑', type: 'warning',
  }).catch(() => false)
}
defineExpose({ canLeave })

async function refresh() {
  if (loading.value || !await canLeave()) return
  loading.value = true
  failure.value = ''
  try {
    const data = await request<Policy[]>(path)
    if (!data.length) throw new ApiError('未找到当前试点版本。')
    const draft = editPolicy(data[0])
    history.value = data
    editor.value = draft
    undo.value = undefined
    stale.value = false
  } catch (err) { failure.value = errorText(err) }
  finally { loading.value = false }
}
onMounted(refresh)

function addBand() {
  if (!splitLast(bands.value)) ElMessage.warning('请先调低上一档上限，至少为末档保留两分钱的范围。')
}

function minutesMode(band: Band) {
  const row = band.materials.find(m => m.code === 'minutes')
  return row ? (row.min ? 'minutes' : 'optional') : ''
}

function changeLimit(index: number) {
  bands.value[index].confirmed = false
  if (bands.value[index + 1]) bands.value[index + 1].confirmed = false
}

async function loadTemplate() {
  const ok = await ElMessageBox.confirm(
    '将替换当前编辑中的五类清单，示例从 1 万、3 万、5 万元起分别要求 A、B、C 版，C 档至 10 万元含本数并需会议纪要。'
    + '这些金额和材料只供试填。所有档位均为待确认，当前生效制度保持不变。',
    '载入五类材料示例？', { confirmButtonText: '载入待确认草稿', cancelButtonText: '取消', type: 'warning' },
  ).catch(() => false)
  if (ok && !saving.value && !loading.value && !stale.value) {
    editor.value = formalTemplate()
    category.value = 'procurement'
  }
}

async function loadPurchase(index: number) {
  const draft = editor.value
  const band = draft?.bands.procurement[index]
  if (!draft || !band || category.value !== 'procurement' || saving.value || loading.value || stale.value) return
  const rows = purchaseTemplate(draft, band)
  const confirmed = await ElMessageBox.confirm(
    '将替换本档现有材料，载入' + rows.map(r => r.label).join('、') + '，每项各 1 份。'
      + '此示例仅供调整，不代表学校要求。只修改本地草稿，发布新版本后生效。',
    '替换采购第 ' + (index + 1) + ' 档材料？',
    { confirmButtonText: '替换本档材料', cancelButtonText: '保留原清单', type: 'warning' },
  ).catch(() => false)
  if (confirmed && category.value === 'procurement' && band === bands.value[index]
    && !saving.value && !loading.value && !stale.value) {
    band.materials = rows
    band.confirmed = false
  }
}

async function publish(previous?: Policy) {
  if (saving.value || loading.value || stale.value || !editor.value) return
  const draft = previous ? editPolicy(previous) : editor.value
  const checked = previous ? validatePolicy(draft) : validation.value
  if (!checked?.rules) {
    if (checked?.category) category.value = checked.category
    ElMessage.warning(checked?.error ?? '请核对材料规则。')
    return
  }
  const { rules } = checked
  const name = draft.name.trim()
  const formalFields = draft.formal ? { formal: true, confirmFormal: true, basis: draft.basis.trim() } : {}
  const pending = rules.filter(rule => !rule.confirmed).length
  const baseVersion = active.value.version
  const action = previous ? '恢复 V' + previous.version + ' · 发布影响预览' : '发布影响预览'
  const body = { baseVersion, name, rules, ...formalFields }
  const original = fingerprint.value
  const session = sessionGeneration()
  let publishing = false
  saving.value = true
  failure.value = ''
  try {
    const impact = await request<PolicyImpact>(path + '/preview', body)
    if (!validImpact(impact, active.value, draft.formal)) throw new ApiError('发布预览不完整，请刷新重试。')
    const confirmed = await ElMessageBox.confirm(h(PolicyImpactView, {
      base: active.value, draft, impact, pending, total: rules.length, discard: !!previous && dirty.value,
    }), action, {
      customClass: 'policy-impact-box', closeOnClickModal: false, autofocus: false,
      confirmButtonText: draft.formal ? '确认按正式制度发布' : previous ? '确认恢复' : '确认发布',
      cancelButtonText: '返回编辑',
    }).catch(() => false)
    if (!confirmed || session !== sessionGeneration()) return
    if (original !== fingerprint.value || active.value.version !== baseVersion)
      throw new ApiError('分档或生效版本已改变，请重新预览。')
    publishing = true
    const saved = await request<Policy>(path, body)
    history.value.unshift(saved)
    editor.value = editPolicy(saved)
    undo.value = undefined
    viewing.value = false
    ElMessage.success('已发布材料规则 V' + saved.version)
  } catch (err) {
    stale.value = err instanceof ApiError && (err.status === 409 || publishing && err.disconnected)
    failure.value = errorText(err) + (stale.value ? ' 请刷新核对最新版本后再编辑。' : '')
    ElMessage.error(failure.value)
  } finally { saving.value = false }
}
</script>

<template>
  <div class="columns policies">
    <section class="panel">
      <div class="panel-title">
        <h2><ListChecks />{{ active?.formal ? '正式制度' : '试点规则' }}<span v-if="active" id="policy-version" class="tag">V{{ active.version }} 生效中</span></h2>
        <div class="row-actions">
          <button id="policy-refresh" class="text-link" :disabled="loading || saving" @click="refresh">
            <RefreshCw :size="15" :class="{ spin: loading }" />刷新
          </button>
          <ElButton v-if="editor" id="policy-preview" type="primary" :disabled="stale || saving || loading"
            @click="publish()">预览发布影响</ElButton>
        </div>
      </div>
      <p v-if="failure" class="error result-placeholder" role="alert">{{ failure }}</p>
      <p v-if="loading" class="result-placeholder">正在读取材料规则…</p>
      <fieldset v-else-if="editor" class="form-body editor" :disabled="saving || stale">
        <PolicyReminders :key="active.version" :version="active.version" @open="category = $event" />
        <div class="policy-mode">
          <div class="row-actions">
            <label class="check"><input id="policy-formal" v-model="editor.formal" type="checkbox" :disabled="active.formal" />按正式制度发布</label>
            <button id="policy-template" class="action-link" :disabled="stale" @click="loadTemplate">载入五类分档示例</button>
          </div>
          <p v-if="editor.formal">已核定 {{ confirmedCount }} / {{ total }} 档。发布后，未确认档位只可保存草稿。分档示例须按校方文件调整。</p>
          <p v-else>试点清单用于联调。载入示例后，仍须核对金额、材料和发布依据。</p>
        </div>
        <label>新版本名称<input id="policy-name" v-model="editor.name" maxlength="48" placeholder="例如 秋季报账材料清单" /></label>
        <label v-if="editor.formal">制度依据<input id="policy-basis" v-model="editor.basis" maxlength="200" placeholder="校方制度名称、文号或财务确认记录" /></label>
        <div class="category-switch" aria-label="选择报账类型">
          <button v-for="key in categoryKeys" :key="key" :id="'policy-category-' + key"
            :aria-pressed="key === category" @click="category = key">
            {{ categories[key] }}<small>{{ editor.formal ? editor.bands[key].filter(b => b.confirmed).length + '/' : '' }}{{ editor.bands[key].length }} 档</small>
          </button>
        </div>
        <div>
          <div class="row-actions batch-actions">
            <h3>{{ categories[category] }}金额分档（元）</h3>
            <button v-if="undo" id="batch-undo" class="action-link" @click="undoBatch">撤销上次批量操作</button>
            <ElButton id="policy-batch" type="primary" plain @click="batching = true">批量配置与核定</ElButton>
          </div>
          <p class="hint">含起止金额。填写每档上限，下一档从上限加 0.01 元起。最少填 0 表示选交，整单最多 8 份。</p>
          <details>
            <summary>查看分档和份数示例</summary>
            <p>例如，采购第一档上限填 10000，发票最少 1 份、最多 3 份。第二档从 10,000.01 元起，可再增加 1 份合同。此例仅说明填法。</p>
          </details>
        </div>
        <section v-for="(band, i) in bands" :key="category + i" class="policy-band">
          <div class="band-heading row-actions">
            <strong>第 {{ i + 1 }} 档</strong>
            <span>{{ startCents(bands, i) ? formatAmount(startCents(bands, i)!) : '待确认' }} 至</span>
            <input v-if="i < bands.length - 1" v-model="band.upper" class="band-upper" inputmode="decimal"
              @input="changeLimit(i)"
              :aria-label="'第 ' + (i + 1) + ' 档上限（元）'" placeholder="上限" />
            <span v-else>999,999,999.99</span>
            <button v-if="category === 'procurement'" class="action-link purchase-template" :data-band="i + 1"
              :disabled="stale" @click="loadPurchase(i)">载入采购五项示例</button>
            <button v-if="bands.length > 1" class="action-link danger band-remove" @click="removeBand(bands, i)">删除此档</button>
          </div>
          <div v-if="editor.formal" class="conditions">
            <label>事前申请
              <select class="band-application" :value="band.materials.find(m => applications.includes(m.code))?.code || ''"
                @change="setCondition(band, 'application', ($event.target as HTMLSelectElement).value)">
                <option value="">不要求</option>
                <option v-for="code in applications" :key="code" :value="code"
                  :disabled="band.materials.length >= 8 && !band.materials.some(m => applications.includes(m.code))">{{ presets[code] }}</option>
              </select>
            </label>
            <label>会议纪要
              <select class="band-minutes" :value="minutesMode(band)"
                @change="setCondition(band, 'minutes', ($event.target as HTMLSelectElement).value)">
                <option value="">不要求</option>
                <option value="minutes" :disabled="band.materials.length >= 8 && !minutesMode(band)">必交</option>
                <option value="optional" :disabled="band.materials.length >= 8 && !minutesMode(band)">选交</option>
              </select>
            </label>
          </div>
          <div v-for="(item, j) in band.materials" :key="j" class="material-row" @input="band.confirmed = false">
            <label>材料类别
              <select class="material-code" :value="item.custom ? '' : item.code"
                @change="pickMaterial(item, ($event.target as HTMLSelectElement).value)">
                <option v-for="(label, code) in presets" :key="code" :value="code">{{ label }}</option>
                <option value="">自定义材料</option>
              </select>
            </label>
            <label>最少（份）<input v-model.number="item.min" type="number" min="0" max="8" class="material-min" /></label>
            <label>最多（份）<input v-model.number="item.max" type="number" min="1" max="8" class="material-max" /></label>
            <button class="icon-link material-remove" aria-label="删除材料" title="删除材料"
              :disabled="band.materials.length === 1" @click="band.materials.splice(j, 1); band.confirmed = false"><Trash2 /></button>
            <div v-if="item.custom" class="custom-fields">
              <label>材料名称<input class="material-name" v-model="item.label" placeholder="如 采购清单" maxlength="24" /></label>
              <label>材料编码<input class="custom-code" v-model="item.code" placeholder="如 purchase_list" maxlength="32" /></label>
            </div>
          </div>
          <button class="action-link row-actions material-add" :disabled="band.materials.length >= 8" @click="addMaterial(band)">
            <Plus :size="15" />添加材料
          </button>
          <label v-if="editor.formal" class="check verify" :class="{ pending: !band.confirmed }">
            <input v-model="band.confirmed" type="checkbox" class="band-confirmed" />
            已核定本档边界、申请单及材料清单{{ band.confirmed ? '' : '（当前仅可存草稿）' }}
          </label>
        </section>
        <div class="add-band">
          <ElButton id="policy-add-band" :disabled="total >= 50" @click="addBand"><Plus :size="16" />新增分档</ElButton>
          <p>新档沿用末档材料，可分别修改。</p>
        </div>
        <div class="publish-bar">
          <p v-if="validation?.error" role="alert" class="error">{{ validation.error }}
            <button v-if="validation.category && category !== validation.category" class="action-link"
              @click="category = validation.category">前往修改</button>
          </p>
          <p v-else-if="stale" class="warn">请刷新后再发布。</p>
          <p v-else>五类共 {{ total }} / 50 档{{ editor.formal ? ' · 待核定 ' + (total - confirmedCount) + ' 档' : '' }}{{ dirty ? ' · 修改尚未发布' : '' }}</p>
          <ElButton id="policy-publish" type="primary" :disabled="!!validation?.error || stale" :loading="saving" @click="publish()">
            预览影响并发布
          </ElButton>
        </div>
      </fieldset>
    </section>
    <aside class="panel">
      <div class="panel-title"><h2><History />版本记录<small>{{ history.length }} 版</small></h2></div>
      <div class="history">
        <div v-for="item in history" :key="item.version" :data-policy-version="item.version" class="list-row">
          <div>
            <h3><span class="tag" :class="{ neutral: item.version !== active.version }">V{{ item.version }}</span> {{ item.name }}</h3>
            <p>{{ localTime(item.publishedAt) }} · {{ item.publisher }}</p>
            <p>{{ item.formal ? '正式制度 · 已核定 ' + item.rules.filter(r => r.confirmed).length + '/' + item.rules.length + ' 档' : '试点' }}</p>
          </div>
          <div class="row-actions">
            <button class="action-link policy-view" @click="selected = item; viewing = true">查看</button>
            <button v-if="item.version !== active.version && (!active.formal || item.formal)" class="action-link policy-restore" :disabled="saving || stale || loading"
              @click="publish(item)">恢复为新版本</button>
          </div>
        </div>
      </div>
    </aside>
  </div>
  <PolicyBatch v-if="batching && editor" :editor="editor" :category="category"
    @close="batching = false" @apply="applyBatch" />
  <ElDrawer v-model="viewing" title="材料规则详情" size="min(560px, 100%)">
    <div v-if="selected" class="policy-history">
      <h2>V{{ selected.version }} · {{ selected.name }}</h2>
      <p>{{ localTime(selected.publishedAt) }} · {{ selected.publisher }}</p>
      <p v-if="selected.formal">发布依据　{{ selected.basis }}</p>
      <section v-for="key in categoryKeys" :key="key">
        <h3>{{ categories[key] }}</h3>
        <div v-for="rule in selected.rules.filter(r => r.category === key)" :key="rule.fromCents" class="policy-summary">
          <strong>{{ formatAmount(rule.fromCents) }} 至 {{ formatAmount(rule.toCents) }} 元</strong>
          <span v-if="selected.formal" class="tag" :class="{ amber: !rule.confirmed }">{{ rule.confirmed ? '已核定' : '仅可存草稿' }}</span>
          <div v-for="item in rule.requirements" :key="item.code" class="requirement">
            <span>{{ item.label }}（{{ item.code }}）</span><span class="tag">{{ quantityText(item) }}</span>
          </div>
        </div>
      </section>
    </div>
  </ElDrawer>
</template>

<style scoped>
.policies, .policy-history { overflow-wrap: anywhere; }
.policies > * { min-width: 0; }
.panel-title { flex-wrap: wrap; padding-block: 9px; }
.policy-mode { background: #eef7f5; padding: 12px 15px; border-radius: 9px; }
.policy-mode .row-actions { flex-wrap: wrap; justify-content: space-between; }
.policy-mode p { margin: 6px 0 0; font-size: 13px; color: var(--muted); }
.editor label.check { display: flex; align-items: center; gap: 7px; font-size: 14px; cursor: pointer; }
.check input[type=checkbox] { width: 16px; height: 16px; accent-color: var(--teal); }
.conditions { display: flex; flex-wrap: wrap; gap: 8px 16px; padding: 10px 16px; border-bottom: 1px solid var(--line); }
.conditions label { display: flex; gap: 6px; align-items: center; font-size: 13px; }
.conditions select { width: auto; height: 34px; padding: 0 8px; }
.verify { padding: 10px 16px; border-top: 1px solid var(--line); color: var(--teal); }
.verify.pending { color: #8a5813; }
.category-switch { display: grid; grid-template-columns: repeat(5, 1fr); gap: 8px; }
.category-switch button { padding: 10px 0; border: 1px solid var(--line); border-radius: 8px; }
.category-switch [aria-pressed=true] { background: #edf9f6; color: var(--teal); font-weight: 600; border-color: currentColor; }
.category-switch small { display: block; margin-top: 5px; font-weight: normal; color: var(--muted); }
summary { cursor: pointer; font-size: 13px; color: var(--teal); margin-top: 7px; }
.policy-band { border: 1px solid var(--line); border-radius: 10px; }
.band-heading { padding: 10px 16px; background: #f4f8f9; border-radius: 10px 10px 0 0; flex-wrap: wrap; min-height: 52px; }
.band-heading strong { color: var(--teal); }
.band-heading .band-remove { margin-left: auto; }
.band-heading input.band-upper { width: 135px; height: 34px; }
.batch-actions { flex-wrap: wrap; margin-bottom: 6px; }
.batch-actions h3 { margin-right: auto; }
.material-row { display: grid; grid-template-columns: minmax(0, 1fr) 98px 98px 34px; align-items: end; gap: 12px; margin: 12px 16px; }
.material-row label { min-width: 0; display: grid; gap: 5px; font-size: 13px; }
.material-row input:not([type=checkbox]), .material-row select { height: 36px; padding: 0 8px; }
.custom-fields { grid-column: 1/-1; display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.material-add { margin: 0 16px 6px; gap: 4px; }
.add-band, .publish-bar { display: flex; align-items: center; gap: 12px; }
.publish-bar { justify-content: space-between; border-top: 1px solid var(--line); padding-top: 16px; }
.history { max-height: 72vh; overflow: auto; }
.history .list-row { gap: 2px 24px; padding: 15px 0 9px; }
.policy-history h3 { margin-top: 20px; }
.policy-history .policy-summary { margin-top: 9px; }
@media (max-width: 1100px) {
  .policies { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 580px) {
  .category-switch { gap: 4px; font-size: 12px; }
  .band-heading { padding: 9px; font-size: 13px; gap: 6px; }
  .material-row { margin: 12px 10px; grid-template-columns: 1fr 1fr 34px; gap: 8px; }
  .material-row > label:first-child { grid-column: 1/-1; }
  .custom-fields { grid-template-columns: 1fr; }
  .material-add { margin-left: 9px; }
  .publish-bar { flex-wrap: wrap; }
}
</style>
