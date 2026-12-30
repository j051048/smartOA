<script setup lang="ts">
import { computed, ref } from 'vue'
import { categories, formatAmount, quantityText, type Category, type Requirement } from './reimbursement'
import { categoryKeys, type Editor, type Policy, type PolicyImpact, type Rule } from './policies'

const props = defineProps<{
  base: Policy; draft: Editor; impact: PolicyImpact; pending: number; total: number; discard: boolean
}>()
const filter = ref<Category | 'all'>('all')
const compare = ref<HTMLElement>()
const changes = computed(() => props.impact.changes.filter(c => filter.value === 'all' || c.category === filter.value))
const groups = [
  { key: 'drafts', label: '草稿' }, { key: 'returned', label: '退回待补正' }, { key: 'inReview', label: '在途' },
] as const
const range = (r: { fromCents: number; toCents: number }) => formatAmount(r.fromCents) + ' 至 ' + formatAmount(r.toCents) + ' 元'
const state = (rule: Rule, formal: boolean) => !formal ? '试点' : rule.confirmed ? '已核定' : '待核定'
const differs = (item: Requirement, other: Rule) => !other.requirements.some(
  r => r.code === item.code && r.label === item.label && r.min === item.min && r.max === item.max)
</script>

<template>
  <div id="policy-impact" tabindex="0">
    <div class="versions">
      <div>
        <b>现行 V{{ base.version }} · {{ impact.previousFormal ? '正式制度' : '试点' }}</b>
        <div>{{ base.name }}</div><small v-if="base.basis">{{ base.basis }}</small>
      </div>
      <div>
        <b>拟发布 V{{ impact.nextVersion }} · {{ impact.formal ? '正式制度' : '试点' }}</b>
        <div>{{ draft.name }}</div><small v-if="draft.formal">{{ draft.basis }}</small>
      </div>
    </div>
    <p>发布后立即生效，新提交和退回重提按新清单核验。已提交的单据继续按原版本审批。</p>
    <p v-if="impact.formal" class="notice">
      已核定 {{ total - pending }} / {{ total }} 档。
      <strong v-if="pending">{{ pending === total ? '全部报账将暂停提交。' : '未核定档位只允许保存草稿。' }}</strong>
      <span v-if="!impact.previousFormal">正式启用后不可退回试点。</span>
    </p>
    <p v-if="discard" class="notice">恢复历史版本后，当前未发布的修改将丢失。</p>
    <div class="compare-title">
      <h3>单据影响</h3>
      <button v-if="impact.changes.length" class="action-link" @click="compare?.scrollIntoView({block: 'start'})">
        查看 {{ impact.changes.length }} 个变化区间 ↓
      </button>
    </div>
    <table>
      <thead><tr><th>状态</th><th>总数</th><th>规则变化</th><th>新档待核定</th><th>材料不符</th><th>金额待补</th></tr></thead>
      <tbody>
        <tr v-for="g in groups" :key="g.key" :data-impact="g.key">
          <th>{{ g.label }}</th><td>{{ impact[g.key].total }}</td><td><b>{{ impact[g.key].changed }}</b></td>
          <td>{{ impact[g.key].unconfirmed }}</td><td>{{ impact[g.key].needsFiles }}</td><td>{{ impact[g.key].unknown }}</td>
        </tr>
      </tbody>
    </table>
    <p class="hint">补正草稿计入退回。新档待核定和材料不符可重叠。金额待补的单据暂不判断。</p>
    <p v-if="impact.inReview.total" class="hint">在途按提交时的版本测算重提影响。下方区间按现行版对比，在途数量可能不同。</p>
    <div ref="compare" class="compare-title">
      <h3>变化区间 · {{ changes.length }}</h3>
      <select v-if="impact.changes.length" v-model="filter" aria-label="按类别查看变化">
        <option value="all">全部类别</option>
        <option v-for="key in categoryKeys" :key="key" :value="key">{{ categories[key] }}</option>
      </select>
    </div>
    <p v-if="!changes.length">所选范围内的材料清单、金额区间和核定状态均无变化。</p>
    <section v-for="c in changes" :key="c.category + c.fromCents" class="comparison">
      <div class="heading">
        <b>{{ categories[c.category] }} · {{ range(c) }}</b>
        <small>草稿 {{ c.drafts }}　退回 {{ c.returned }}　在途 {{ c.inReview }}</small>
      </div>
      <div class="versions">
        <div v-for="(rule, i) in [c.before, c.after]" :key="i">
          <b>{{ i ? '新规' : '现行' }} · {{ state(rule, i ? impact.formal : impact.previousFormal) }}</b>
          <small>{{ range(rule) }}</small>
          <div v-for="m in rule.requirements" :key="m.code" :class="{ changed: differs(m, i ? c.before : c.after) }">
            {{ m.label }} · {{ quantityText(m) }}
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style>
.el-message-box.policy-impact-box { max-width: 840px; width: calc(100vw - 36px); }
.policy-impact-box .el-message-box__message { width: 100%; min-width: 0; }
</style>
<style scoped>
#policy-impact { max-height: 67vh; overflow: auto; padding: 1px 6px 2px 1px; line-height: 1.65; font-size: 14px; }
#policy-impact p { margin: 6px 0; line-height: 1.6; }
#policy-impact h3 { margin: 14px 0 6px; }
.versions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.versions > div { padding: 10px 13px; background: #f4f7f8; border-radius: 8px; }
.versions > div:last-child { background: #ebf8f5; }
.versions > div:last-child b, td b { color: var(--teal); }
.versions small { display: block; color: var(--muted); font-size: 12px; }
.notice { background: #fff5e1; border-radius: 7px; padding: 8px 12px; color: #87560c; }
.notice strong { display: inline; color: inherit; }
.hint { font-size: 12px; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: 6px 5px; text-align: right; border-bottom: 1px solid var(--line); }
th:first-child { text-align: left; }
thead { background: #f4f7f8; font-size: 13px; }
.compare-title, .heading { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; justify-content: space-between; }
select { border: 1px solid var(--line); border-radius: 6px; background: white; padding: 4px 10px; }
.comparison { padding: 12px 0; border-top: 1px solid var(--line); font-size: 13px; }
.heading { margin-bottom: 7px; }
.heading small { font-size: 12px; color: var(--muted); }
.changed { font-weight: 600; color: #995411; }
.versions > div:last-child .changed { color: var(--teal); }
@media (max-width: 560px) {
  .versions { grid-template-columns: minmax(0, 1fr); }
  th, td { font-size: 12px; padding: 5px 2px; }
  #policy-impact { max-height: 60vh; }
}
</style>
