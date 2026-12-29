<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElButton } from 'element-plus'
import { BookCheck, Plus } from '@lucide/vue'
import { type Scene } from './model-center'
import { facts, fields, evidenceLabel } from './quality-labels'
import { type Fact, type Field, type Sample, type SampleChange, sceneLabels, sources, className,
  sceneFields, enabled, pending } from './quality'

const props = defineProps<{ samples:Sample[]; busy:boolean }>()
const emit = defineEmits<{ change:[change:SampleChange, summary:string] }>()
const scope = ref(''), sceneFilter = ref<Scene|''>(''), sourceFilter = ref('')
const scene = ref<Scene>('voucher'), field = ref<Field>('AMOUNT'), fact = ref<Fact>('CONFLICT'), label = ref('')
const standards = computed(()=>props.samples.filter(enabled))
const positive = computed(()=>standards.value.filter(s=>s.expected).length)
const waiting = computed(()=>props.samples.filter(pending).length)
const full = computed(()=>standards.value.length>=48)
const state = (s:Sample) => enabled(s) ? 'active' : pending(s) ? 'pending' : 'off'
const rows = computed(()=>props.samples.filter(s=>(!scope.value || state(s)===scope.value) &&
  (!sceneFilter.value || s.scene===sceneFilter.value) && (!sourceFilter.value || s.source===sourceFilter.value))
  .sort((a,b)=>Number(pending(b))-Number(pending(a)) || b.id-a.id))
watch(scene,s=>field.value=sceneFields[s][0])
function add() {
  if (!label.value || full.value) return
  const expected = label.value==='true'
  emit('change',{scene:scene.value,field:field.value,fact:fact.value,expected},
    [sceneLabels[scene.value], fields[field.value], facts[fact.value], className(expected)].join(' · ')+' 将加入标准集。')
}
function edit(s:Sample,expected:boolean|null,active:boolean) {
  const desc = active ? '设为“'+className(expected)+'”并纳入标准集' : '停用'
  emit('change',{id:s.id,version:s.version,active,expected},
    '将样本 #'+s.id+'（'+fields[s.field]+'）'+desc+'。历史评测会保留原标注。')
}
</script>

<template>
  <section class="panel">
    <div class="panel-title">
      <h2><BookCheck/>标准测试集</h2>
      <span>生效 {{ standards.length }} / 48　专项 {{ positive }}　常规 {{ standards.length-positive }}　待标注 {{ waiting }}</span>
    </div>
    <form @submit.prevent="add">
      <fieldset :disabled="busy || full" class="tools">
        <label>场景<select id="quality-scene" v-model="scene">
          <option v-for="(name,key) in sceneLabels" :key="key" :value="key">{{ name }}</option>
        </select></label>
        <label>字段<select id="quality-field" v-model="field">
          <option v-for="f in sceneFields[scene]" :key="f" :value="f">{{ fields[f] }}</option>
        </select></label>
        <label>依据<select id="quality-fact" v-model="fact">
          <option v-for="(name,key) in facts" :key="key" :value="key">{{ name }}</option>
        </select></label>
        <label>标准答案<select id="quality-expected" v-model="label">
          <option disabled value="">请选择</option><option value="true">专项核查</option><option value="false">常规核对</option>
        </select></label>
        <ElButton id="quality-add" :disabled="!label || full || busy" type="primary" native-type="submit"><Plus :size="15"/>添加样本</ElButton>
      </fieldset>
      <p v-if="full" class="warn">标准集已满，请先停用不再使用的样本。</p>
      <p>财务纠错只保留去标识化的核查依据。请判断目标字段是否需要专项核查，标注后才会用于评测。仅需确认或对照原件时选择常规核对。</p>
    </form>
  </section>
  <section class="panel">
    <div class="tools">
      <label>状态<select v-model="scope" id="quality-scope">
        <option value="">全部状态</option><option value="pending">待标注</option>
        <option value="active">已纳入</option><option value="off">已停用</option>
      </select></label>
      <label>来源<select v-model="sourceFilter">
        <option value="">全部来源</option><option v-for="(name,key) in sources" :key="key" :value="key">{{ name }}</option>
      </select></label>
      <label>场景<select v-model="sceneFilter">
        <option value="">全部场景</option><option v-for="(name,key) in sceneLabels" :key="key" :value="key">{{ name }}</option>
      </select></label>
      <small>显示 {{ rows.length }} 份 · 待标注最多显示最近 100 份</small>
    </div>
    <div v-if="rows.length" class="scroll">
      <table class="office-table" aria-label="标准样本与纠错待标注列表">
        <thead><tr><th>场景与来源</th><th>目标字段与依据</th><th>标准答案</th><th>标注与管理</th></tr></thead>
        <tbody><tr v-for="s in rows" :key="s.id" :data-sample-id="s.id">
          <td><strong>{{ sceneLabels[s.scene] }}</strong><small>#{{ s.id }} · {{ sources[s.source] }}</small></td>
          <td class="evidence">{{ fields[s.field] }} · {{ facts[s.request.facts[s.field]!] }}
            <small v-if="s.request.signals[s.field]?.length">{{ evidenceLabel(s.request.signals[s.field]!) }}</small>
          </td>
          <td><b :class="{warn:pending(s)}">{{ className(s.expected) }}</b><small v-if="state(s)==='off'">已停用</small></td>
          <td><span v-if="s.source==='builtin'">内置只读</span>
            <div v-else class="buttons">
              <button v-if="s.expected!==true" :data-label-positive="s.id" :disabled="busy || (!s.active && full)"
                @click="edit(s,true,true)">标为专项</button>
              <button v-if="s.expected!==false" :data-label-negative="s.id" :disabled="busy || (!s.active && full)"
                @click="edit(s,false,true)">标为常规</button>
              <button v-if="s.active || pending(s) || s.expected!==null" :data-toggle-sample="s.id" :disabled="busy || (state(s)==='off' && full)"
                @click="edit(s,s.expected,state(s)==='off')">{{ state(s)==='off'?'重新纳入':'停用' }}</button>
            </div>
          </td>
        </tr></tbody>
      </table>
    </div>
    <p v-else class="empty">暂无符合条件的样本。</p>
  </section>
</template>

<style scoped>
@import './agent.css';
.panel-title span,.tools,p { font-size:13px; color:#4b656b }
.tools { gap:10px 16px }
select { font:inherit; color:#1d4447; min-width:96px; height:36px; padding:6px 9px }
form p { padding:0 22px 14px }
.buttons { display:flex; gap:14px }
.buttons button { color:var(--teal); cursor:pointer; min-height:26px }
.buttons :disabled { cursor:default; opacity:.45 }
.evidence { white-space:normal!important; min-width:165px; max-width:320px }
.evidence small { line-height:1.5 }
.warn,.office-table .warn { color:#995019 }
@media(max-width:720px) {
  .tools label { display:grid; gap:5px; flex:1 1 42%; min-width:0 }
  form p { padding-inline:14px }
  .office-table :is(td,th):last-child { position:static; box-shadow:none }
  .buttons { flex-direction:column; gap:6px }
}
</style>
