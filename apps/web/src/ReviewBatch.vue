<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { ElButton, ElDialog } from 'element-plus'
import { CheckCheck, Undo2 } from '@lucide/vue'
import { request, sessionGeneration } from './api'
import type { Brief } from '../../shared/approval-brief'
import { claimReceipt } from '../../shared/claim-receipt'
import { onAgreement } from '../../shared/claim-flow'
import { approvalPath, formatAmount } from './reimbursement'
import type { Claim, Decision } from './office'
import { batchProblem, processQueue, type Outcome } from './approval-queue'

const props=defineProps<{ selected:Claim[]; actor:number; briefs:Record<number,Brief>; disabled:boolean }>()
const emit=defineEmits<{ clear:[]; lock:[value:boolean]; complete:[]; inspect:[id:number] }>()
const modal=ref(false)
const action=ref<Decision>('approved')
const list=shallowRef<Claim[]>([])
const note=ref('')
const checked=ref(false)
const running=ref(false)
const finished=ref(false)
const stop=ref(false)
const outcomes=ref<Record<number,Outcome>>({})
const accept=computed(()=>action.value==='approved')
const verb=computed(()=>accept.value?'同意':'退回')
const allowed=computed(()=>props.selected.filter(c=>!batchProblem(c,props.actor,props.briefs[c.id],'approved')))
const total=(rows: Claim[])=>formatAmount(rows.reduce((sum,c)=>sum+c.amountCents,0))
const succeeded=computed(()=>Object.values(outcomes.value).filter(o=>o.state==='done').length)
const problem=(c:Claim)=>batchProblem(c,props.actor,props.briefs[c.id],action.value)
const ready=computed(()=>!running.value && !finished.value && checked.value && !!note.value.trim()
  && note.value.length<=500 && list.value.length>0 && list.value.every(c=>!problem(c)))
const statuses={done:'已办理',failed:'未办理',skipped:'未发送',uncertain:'待核实'}
let mounted=true
onBeforeUnmount(()=>{mounted=false})
function prepare(value:Decision){
  if (running.value || props.disabled || !props.selected.length) return
  action.value=value
  list.value=[...props.selected]
  outcomes.value={}
  finished.value=stop.value=checked.value=false
  note.value=''
  modal.value=true
}
function inspect(id:number){
  if (running.value) return
  modal.value=false
  emit('inspect',id)
}
function drop(id:number){ list.value=list.value.filter(c=>c.id!==id); checked.value=false }
function nextLabel(c:Claim){
  const result=outcomes.value[c.id]
  if(result?.saved) {
    const receipt=claimReceipt(result.saved,approvalPath,action.value)
    return result.saved.archiveNo ? '已归档 · '+result.saved.archiveNo+' · '+receipt.note : receipt.next
  }
  if(result) return result.reason
  if(finished.value || running.value) return '等待办理'
  if(problem(c)) return problem(c)+'，请单独处理'
  if(!accept.value) return '退回 '+c.submitterName+(c.budget?.state==='held'?'，释放占用':'')
  return onAgreement(c,approvalPath).message
}
async function confirm(){
  if(!ready.value || props.disabled) return
  running.value=true
  emit('lock',true)
  const generation=sessionGeneration()
  const live=()=>mounted && generation===sessionGeneration()
  try {
    await processQueue(list.value,props.actor,props.briefs,action.value,note.value,
      (id,body)=>request<Claim>('claims/'+id+'/decisions',body),
      ()=>live() && !stop.value,
      row=>{ if(live()) outcomes.value[row.id]=row })
  } finally {
    finished.value=true
    running.value=false
    emit('lock',false)
    if(live()) emit('complete')
  }
}
</script>
<template>
  <div v-if="selected.length" class="batch-bar" id="claim-batch">
    <span>已选 <strong>{{ selected.length }}</strong> 笔　¥ {{ total(selected) }}</span>
    <button class="text-link" :disabled="disabled" @click="emit('clear')">取消选择</button>
    <span class="batch-count">符合批量同意条件 {{ allowed.length }} 笔</span>
    <ElButton id="batch-return" :disabled="disabled" @click="prepare('rejected')"><Undo2 :size="15"/>批量退回</ElButton>
    <ElButton id="batch-approve" type="primary" :disabled="disabled || !allowed.length" @click="prepare('approved')">
      <CheckCheck :size="16"/>批量同意
    </ElButton>
  </div>
  <ElDialog v-model="modal" :title="finished?'办理结果':'批量'+verb+' · 确认清单'" append-to-body
    width="min(670px, 95vw)" :show-close="!running" :close-on-click-modal="false" :close-on-press-escape="!running" destroy-on-close>
    <section id="batch-preview">
      <b v-if="finished" id="batch-success" role="status">成功 {{ succeeded }} 笔，其他 {{ list.length-succeeded }} 笔</b>
      <b v-else>共 {{ list.length }} 笔　¥ {{ total(list) }}</b>
      <p v-if="running" aria-live="polite">已处理 {{ Object.keys(outcomes).length }} / {{ list.length }} 笔，请勿离开页面。</p>
      <p v-else-if="finished">{{ succeeded===list.length ? '本批已全部办理。' : '已成功的决定即时生效。遇到结果未确认的单据，请先查询已办记录。' }}</p>
      <p v-else>{{ accept ? '正式制度下无待核事项的单人主审可批量同意。终审将归档并结转已占用经费。' : '所选报账将分别退回经办人。仅当退回原因相同时使用，需标注原文时请单独处理。' }}</p>
      <div class="batch-list">
        <div v-for="c in list" :key="c.id" :data-batch-id="c.id" class="batch-row">
          <div>
            <b>{{ c.title }}　¥ {{ formatAmount(c.amountCents) }}</b>
            <small>{{ c.claimNo }} · 第 {{ c.revision }} 版 · {{ c.submitterName }} · {{ c.unitName }} · {{ approvalPath[c.stage-1] }}</small>
            <small :class="{bad:outcomes[c.id] ? outcomes[c.id].state!=='done' : !running && !!problem(c)}">{{ nextLabel(c) }}</small>
          </div>
          <span v-if="outcomes[c.id]" :class="{bad:outcomes[c.id].state!=='done'}">{{ statuses[outcomes[c.id].state] }}</span>
          <div v-else-if="!running && !finished" class="tools">
            <button class="text-link" @click="inspect(c.id)">详情</button>
            <button class="text-link" @click="drop(c.id)">移除</button>
          </div>
        </div>
      </div>
      <template v-if="!running && !finished">
        <p v-if="list.some(problem)" class="bad">请先移除需单独处理的单据。</p>
        <label :for="'batch-note'">{{ accept?'统一审批意见':'共同退回原因' }}（必填）</label>
        <textarea id="batch-note" v-model="note" rows="2" maxlength="500" :placeholder="accept?'请说明审核意见':'请写明经办人需补充或修改的内容'" />
        <label class="confirm"><input type="checkbox" id="batch-checked" v-model="checked">已逐笔核对上述单据及办理结果</label>
      </template>
    </section>
    <template #footer>
      <ElButton v-if="running" :disabled="stop" @click="stop=true">{{ stop?'正在停止…':'本笔完成后停止' }}</ElButton>
      <ElButton v-else-if="finished" id="batch-close" type="primary" @click="modal=false">完成</ElButton>
      <template v-else>
        <ElButton @click="modal=false">取消</ElButton>
        <ElButton id="batch-confirm" :type="accept?'primary':'danger'" :disabled="!ready" @click="confirm">确认{{ verb }} {{ list.length }} 笔</ElButton>
      </template>
    </template>
  </ElDialog>
</template>
<style scoped>
.batch-bar,.batch-row,.confirm,.tools { display:flex;align-items:center;gap:10px }
.batch-bar { flex-wrap:wrap;padding:12px 22px;background:#eaf6f3;font-size:13px;color:#105c56 }
.batch-count { margin-left:auto }
.batch-bar .el-button { margin-left:0 }
.batch-row { padding:12px 0;justify-content:space-between;border-bottom:1px solid #e4edec }
.batch-row div:first-child { min-width:0;overflow-wrap:anywhere }
.batch-row small { display:block;margin-top:5px;color:#507170;font-size:13px }
.batch-row span,.tools { flex-shrink:0;color:#08675d }
#batch-preview { text-align:left;color:#26434d }
#batch-preview p { margin:8px 0 12px;line-height:1.65 }
.batch-list { max-height:36vh;overflow:auto;margin:10px 0 16px }
#batch-preview .bad {color:#ac411a}
#batch-note { box-sizing:border-box;display:block;width:100%;padding:10px;border:1px solid #c6d9d9;border-radius:6px;margin:8px 0 12px;font:inherit }
.confirm input {width:16px;height:16px;accent-color:#007568}
</style>
