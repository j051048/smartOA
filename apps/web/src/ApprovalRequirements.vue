<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElButton } from 'element-plus'
import { LockKeyhole, ShieldCheck } from '@lucide/vue'
import { approvers, roles, type Unit } from './office'
import { missingStages, stages, type Center, type Commit, type Stage } from './approval-center'

const props = defineProps<{ center: Center; units: Unit[]; commit: Commit; schoolStandard: boolean }>()
defineEmits<{ rules: [unitId: number] }>()
const role = (s: Stage) => roles[approvers[s - 1]]
const saved = computed(() => props.center.required)
const selected = ref<Stage[]>([])
const version = ref(0)
const reason = ref('')
const next = computed(() => stages.filter(s => props.schoolStandard || s < 3 || selected.value.includes(s)))
const stale = computed(() => version.value !== saved.value.version)
const changed = computed(() => saved.value.stages.join() !== next.value.join())
const dirty = computed(() => stale.value || changed.value || !!reason.value.trim())
const conflicts = computed(() => {
  const unit = new Map(props.units.map(u => [u.id,u.name]))
  return props.center.rules.map(rule => ({ rule, unit: unit.get(rule.unitId), missing: missingStages(rule, next.value) }))
    .filter(r => r.missing.length)
})
const ready = computed(() => !props.schoolStandard && !stale.value && changed.value && !!reason.value.trim() && !conflicts.value.length)
function reset() {
  version.value = saved.value.version
  selected.value = [...saved.value.stages]
  reason.value = ''
}
reset()
watch(saved, (_, old) => {
  if (version.value === old.version && !reason.value.trim() &&
    next.value.join() === old.stages.join()) reset()
})
defineExpose({ dirty })
async function save() {
  if (!ready.value) return
  const body = { version: version.value, stages: next.value, reason: reason.value.trim() }
  const message = '全校报账必经岗位从「' + saved.value.stages.map(role).join('、') + '」调整为「' +
    next.value.map(role).join('、') + '」。新提交和退回重提立即生效，已在审批的单据沿用原路线。'
  if (await props.commit('required', body, '保存必经岗位', message)) reset()
}
</script>

<template>
  <section class="editor form-body">
    <header>
      <h2><ShieldCheck :size="19" />全校报账必经岗位 <small>{{ schoolStandard ? '学校标准四级' : saved.version ? '版本 ' + saved.version : '初始设置' }}</small></h2>
      <p v-if="schoolStandard">所有类别和金额的报账都须依次通过四级审批。部门规则仍可按需设置会签人。</p>
      <p v-else>当前必经岗位为{{ saved.stages.map(role).join('、') }}。未命中部门规则的报账仍走四级审批。</p>
    </header>
    <div class="stages">
      <label v-for="s in stages" :key="s" :class="{ selected: next.includes(s), fixed: schoolStandard || s < 3 }">
        <span>
          <strong>{{ role(s) }}</strong>
          <LockKeyhole v-if="schoolStandard || s < 3" :size="16" />
          <input v-else :id="'required-stage-' + s" v-model="selected" type="checkbox" :value="s" />
        </span>
        <small>{{ schoolStandard || s < 3 ? '固定必经' : next.includes(s) ? '全校必经' : '按部门规则选用' }}</small>
      </label>
    </div>
    <div id="required-impact" aria-live="polite">
      <p v-if="stale" class="error">其他管理员已修改必经岗位。请先载入最新设置再调整。</p>
      <template v-else-if="conflicts.length">
        <p class="error">{{ conflicts.length }} 条启用中的规则缺少必经岗位。{{ schoolStandard ? '命中这些规则的申请无法提交，请补齐四级或停用旧规则。' : '请先补齐或停用这些规则，再保存全校设置。' }}</p>
        <div class="conflicts">
          <div v-for="c in conflicts" :key="c.rule.id" class="conflict">
            <strong>{{ c.unit }} · {{ c.rule.name }}</strong>
            <span>缺少{{ c.missing.map(role).join('、') }}</span>
            <button class="text-link" @click="$emit('rules', c.rule.unitId)">查看部门规则</button>
          </div>
        </div>
      </template>
      <p v-else class="ok">已检查全校 {{ center.rules.filter(r => r.enabled).length }} 条启用中的规则，均包含所选岗位。</p>
      <p v-if="schoolStandard">代理、交接、会签和加签都不能省去主审。旧版在途单据若缺少审批岗位，须由当前审批人退回，修复规则后再提交。已归档单据保留原签署记录。</p>
      <p v-else>保存后，新提交和退回重提按新要求校验。在途单据沿用原路线，代理、交接和会签均不能省去必经岗位。</p>
    </div>
    <label v-if="!schoolStandard" class="reason">调整原因<input id="required-reason" v-model="reason" maxlength="200" placeholder="请填写校内依据或调整原因，最多 200 字" /></label>
    <div v-if="!schoolStandard" class="row-actions">
      <ElButton id="required-save" type="primary" :disabled="!ready" @click="save">保存必经岗位</ElButton>
      <button id="required-reset" class="text-link" @click="reset">{{ stale ? '载入最新设置' : '恢复已保存配置' }}</button>
    </div>
  </section>
</template>

<style scoped>
h2, .stages span, .conflict { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
small, p { color:var(--muted); font-weight:400; font-size:13px; }
p { margin:6px 0 0; line-height:1.75; }
h2 svg, .ok { color:var(--teal); }
.stages { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(175px,100%),1fr)); gap:12px; }
.stages label { display:grid; gap:8px; padding:16px; border:1px solid var(--line); border-radius:10px; cursor:pointer; }
.stages label.selected { background:#effaf6; border-color:#92caba; color:var(--teal); }
.stages label.fixed { cursor:default; }
.stages span { justify-content:space-between; }
.stages input { width:17px; height:17px; margin:0; accent-color:var(--teal); }
#required-impact { padding:10px 0 16px; border-block:1px solid var(--line); }
.conflicts { max-height:240px; overflow-y:auto; }
.conflict { padding:10px 0; overflow-wrap:anywhere; }
.conflict span, p.error { color:#a84417; }
.conflict button { margin-left:auto; }
.reason { display:grid; gap:8px; }
</style>
