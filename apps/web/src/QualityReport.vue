<script setup lang="ts">
import { computed, ref } from 'vue'
import { ElButton } from 'element-plus'
import { ChartColumn, ClipboardCheck } from '@lucide/vue'
import { localTime } from './office'
import { money, statuses, type Scene } from './model-center'
import { actionLabel, evidenceLabel, facts, fields } from './quality-labels'
import { className, digestText, missed, percent, publicationBlock, resultLabel, running, runLabels,
  sceneLabels, unhandled, type Result, type Run, type Stats } from './quality'

const props = defineProps<{run:Run; version:number; digest:string; busy:boolean; superseded:boolean}>()
const emit = defineEmits<{ack:[];publish:[]}>()
const metrics = {accuracy:'准确率', missRate:'漏报率', falseRate:'误报率'}
const sides = {baseline:'基线', candidate:'候选'}
const scene = ref<Scene|''>(''), filter = ref('')
const warning = computed(()=>props.run.state==='ALERT' || props.run.state==='FAILED')
const block = computed(()=>publicationBlock(props.run,props.version,props.digest) ||
  (props.superseded?'已有更新的评测，请查看最新结果。':''))
const rows = computed(()=>props.run.items.filter(item=>
  (!scene.value || item.sample.scene===scene.value) &&
  (!filter.value || (filter.value==='wrong' ? missed(item) :
    [item.candidate,item.baseline].some(r=>r && r.status!=='OK')))))
const summary = (s:Stats)=>s.tp+s.tn+s.fp+s.fn
function action(r:Result|null) {
  if (!r) return '—'
  return r.status==='OK' ? actionLabel(r.action) : statuses[r.status as keyof typeof statuses] || r.status
}
function worse(key:keyof typeof metrics) {
  const a=props.run.baseline[key], b=props.run.candidate[key]
  return a!=null && b!=null && (key==='accuracy' ? b<a : b>a)
}
</script>

<template>
  <section class="panel report" id="quality-report" :data-state="run.state">
    <div class="panel-title">
      <h2><ChartColumn/>{{ run.upgrade?'升级回归':'模型对比' }} #{{ run.id }}
        <span class="badge" :class="{warn:warning}">{{ runLabels[run.state] }}</span></h2>
      <small>{{ run.actor }} · {{ localTime(run.createdAt) }}　V{{ run.version }} · 标准集 {{ digestText(run.dataset) }}</small>
    </div>
    <div class="summary">
      <div class="decision" :class="{alert:warning}" role="status">
        <div>
          <b>{{ run.message || runLabels[run.state] }}</b>
          <p v-if="running(run)">已完成 {{ run.completed }} / {{ run.total }} 次调用。后台会继续执行，稍后可回到此页查看。</p>
          <p v-else-if="run.acknowledged">已处理 · {{ run.ackReason }}</p>
          <p v-else-if="run.upgrade && run.state==='PASSED'">{{ block || '请核对全部变更。仅最新评测可发布，有效期为发起后 24 小时。' }}</p>
          <p v-else-if="!run.upgrade">仅对比模型表现，不更改业务配置。</p>
          <p v-else-if="warning">升级未生效。请检查逐例结果并重新评测。</p>
        </div>
        <ElButton v-if="unhandled(run)" id="quality-ack" :disabled="busy" @click="emit('ack')">处理预警</ElButton>
        <ElButton v-if="run.upgrade && run.state==='PASSED'" type="primary" id="quality-publish" :disabled="busy || !!block"
          @click="emit('publish')">确认发布</ElButton>
      </div>
      <progress v-if="running(run)" :max="run.total" :value="run.completed" aria-label="回归评测进度"/>
      <div class="models">
        <p v-for="name in run.models" :key="name">{{ name }}</p>
      </div>
      <div v-if="run.upgrade" class="changes">
        <b>变更原因　{{ run.reason }}</b>
        <p v-for="line in run.changes" :key="line">{{ line }}</p>
      </div>
      <div class="measures">
        <div v-for="(title,key) in metrics" :key="key" class="meter" :class="{worse:worse(key)}">
          <h3>{{ title }}</h3>
          <div v-for="(name,side) in sides" :key="side" :class="side">
            <span>{{ name }}</span>
            <div class="track"><i :style="{width:(run[side][key] || 0)+'%'}"/></div>
            <strong>{{ percent(run[side][key]) }}</strong>
          </div>
        </div>
      </div>
    </div>
    <div class="scroll">
      <table class="office-table" aria-label="基线与候选模型评测成本和分类结果">
        <thead><tr><th>模型</th><th>有效 / 样本</th><th>正确</th><th>漏报</th><th>误报</th><th>失败</th><th>输入 / 输出 Token</th><th>评测费用</th></tr></thead>
        <tbody><tr v-for="(name,side) in sides" :key="side">
          <td><strong>{{ name }}</strong></td><td>{{ summary(run[side]) }} / {{ run.items.length }}</td>
          <td>{{ run[side].tp+run[side].tn }}</td><td>{{ run[side].fn }}</td><td>{{ run[side].fp }}</td><td>{{ run[side].failed }}</td>
          <td>{{ run[side].inputTokens }} / {{ run[side].outputTokens }}</td><td><b>{{ money(run[side].cost) }}</b></td>
        </tr></tbody>
      </table>
    </div>
    <div class="note">
      <p>每个场景单独验收。候选准确率至少 80%，漏报率与误报率各不超过 20%，两类错误均不得多于基线。任何调用失败都会阻止升级。</p>
      <p>指标衡量的是字段是否需要专项核查。准确率按有效结果统计，漏报率和误报率分别以应专项、应常规的有效样本为分母。无有效样本时显示“—”。</p>
    </div>
  </section>
  <section class="panel">
    <div class="panel-title"><h2><ClipboardCheck/>逐例核对 <small>{{ rows.length }} 份</small></h2>
      <div class="filters">
        <select v-model="scene" aria-label="筛选评测场景">
          <option value="">全部场景</option>
          <option v-for="s in run.scenes" :key="s" :value="s">{{ sceneLabels[s] }}</option>
        </select>
        <select id="quality-filter" v-model="filter" aria-label="筛选评测结果">
          <option value="">全部结果</option><option value="wrong">候选漏报或误报</option><option value="failed">调用失败</option>
        </select>
      </div>
    </div>
    <div v-if="rows.length" class="scroll">
      <table class="office-table" aria-label="按评测时的字段和标准答案逐例核对">
        <thead><tr><th>样本与核查依据</th><th>标准答案</th><th>基线</th><th>候选</th></tr></thead>
        <tbody><tr v-for="item in rows" :key="item.sample.id" :data-case-id="item.sample.id">
          <td><strong>#{{ item.sample.id }} · {{ sceneLabels[item.sample.scene] }}</strong>
            <small>{{ fields[item.sample.field] }} · {{ facts[item.sample.request.facts[item.sample.field]!] }}</small>
            <small>{{ evidenceLabel(item.sample.request.signals[item.sample.field] || []) }}</small></td>
          <td>{{ className(item.sample.expected) }}</td>
          <td v-for="(_,side) in sides" :key="side">
            <b :class="{bad:item[side] && resultLabel(item[side],item.sample.expected)!=='正确'}">{{ resultLabel(item[side],item.sample.expected) }}</b>
            <template v-if="item[side]">
              · {{ action(item[side]) }}
              <small>{{ item[side]!.model }} · {{ money(item[side]!.cost) }}</small>
            </template>
          </td>
        </tr></tbody>
      </table>
    </div>
    <p v-else class="empty">暂无符合条件的样本。</p>
  </section>
</template>

<style scoped>
@import './agent.css';
.badge { padding:4px 10px; background:#e2f5ef; border-radius:14px; color:var(--teal); font-size:12px }
.summary { padding:16px 22px; display:grid; gap:14px; grid-template-columns:minmax(0,1fr) }
.decision { background:#eff8f5; color:#075c58; padding:13px 16px; display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; border-radius:10px }
.decision p { color:inherit; margin-top:2px; font-size:13px }
.alert,.warn { color:#944316; background:#fff3e6 }
progress { height:7px; width:100%; accent-color:var(--teal) }
.models,.changes,.note { font-size:13px; overflow-wrap:anywhere; line-height:1.65 }
.changes { padding:0 12px; border-left:3px solid #c4dfd8 }
.models p,.changes p { color:#456168 }
.measures { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:28px }
.meter h3 { margin-bottom:8px; color:#284653 }
.baseline,.candidate { display:grid; grid-template-columns:32px minmax(28px,1fr) 74px; align-items:center; gap:8px; font-size:13px; color:#516d76; margin-top:5px }
.track { background:#eef3f1; height:8px; border-radius:5px }
.track i { display:block; background:#94a9b1; height:100%; border-radius:inherit }
.meter strong { text-align:right; font-size:15px }
.candidate { color:var(--teal) }
.candidate i { background:#178c7c }
.worse .candidate,.office-table .bad { color:#a34a16 }
.worse .candidate i { background:#d67337 }
.note { border-top:1px solid var(--line); padding:12px 22px }
.filters { display:flex; gap:8px; flex-wrap:wrap }
.filters select { font:inherit; font-size:13px; height:34px; padding:6px 9px }
.office-table small { max-width:270px; white-space:normal; overflow-wrap:anywhere }
.report .office-table td:first-child { min-width:85px }
@media(max-width:820px) {
  .measures { grid-template-columns:1fr; gap:12px }
  .summary,.note { padding:14px }
  .office-table :is(td,th):last-child { position:static; box-shadow:none }
}
</style>
