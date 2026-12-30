<script setup lang="ts">
import { onScopeDispose, ref, shallowRef } from 'vue'
import { ElButton } from 'element-plus'
import { Download, FileLock2, RefreshCw } from '@lucide/vue'
import { commercialPath, points, type Board } from './school-billing'
import { localTime } from './office'
import { downloadStatement, request, errorText } from './api'

type Snapshot={
  month:string;version:number;licensed:boolean;frozen:boolean;canFreeze:boolean;reason:string
  sha256:string;frozenAt:string;calls:number;settled:string;available:string;overage:string;matches:boolean
}
const props=defineProps<{board:Board}>()
const path=commercialPath+'/statement'
const data=shallowRef<Snapshot>(),busy=ref(false),writing=ref(false),confirm=ref(false),failure=ref(''),expected=ref('')
const controller=new AbortController(),signal=controller.signal
const month=props.board.month
async function run(action:'check'|'download'|'freeze'){
  if(busy.value)return
  failure.value=''
  busy.value=true
  writing.value=action!=='check'
  const snapshot=data.value
  confirm.value=false
  try {
    if(action==='download')return await downloadStatement(month,signal)
    if(action==='freeze'&&!snapshot?.canFreeze)return
    const result=action==='check'?await request<Snapshot>(path+'?month='+month,undefined,undefined,signal)
      :await request<Snapshot>(path,{month,version:snapshot!.version},undefined,signal)
    if(!signal.aborted)data.value=result
  }catch(e){
    if(action!=='download')data.value=undefined
    failure.value=errorText(e)
  }finally{busy.value=false;writing.value=false}
}
void run('check')
onScopeDispose(()=>controller.abort())
defineExpose({canLeave:()=>!writing.value})
</script>

<template>
  <section class="panel" id="monthly-statement">
    <div class="line">
      <h2><FileLock2 :size="18"/>月结冻结与核对</h2>
      <button id="statement-check" class="text-link" :disabled="busy" @click="run('check')"><RefreshCw :size="15" :class="{spin:busy}"/>重新核对</button>
    </div>
    <p v-if="failure" role="alert" class="error">{{failure}}</p>
    <p v-if="!data && busy" role="status">核对当月记录…</p>
    <template v-if="data">
      <div class="line summary">
        <b>{{ data.month }} · {{ data.licensed?'授权':'试算' }} V{{ data.version }}</b>
        <span>{{ data.calls }} 笔 · 结算 {{ points(data.settled) }} 分 · 可用 {{ points(data.available) }} 分</span>
      </div>
      <template v-if="data.frozen">
        <div class="line">
          <b :class="{error:!data.matches}">{{ data.matches?'冻结文件与当前记录一致':'核对异常，请暂停使用此账单并联系运维' }}</b>
          <small>{{ localTime(data.frozenAt) }} 冻结</small>
        </div>
        <p>SHA-256 <code id="statement-digest">{{ data.sha256 }}</code></p>
        <label>核对独立留存的摘要<input id="statement-expected" v-model.trim="expected" placeholder="粘贴库外保管的 64 位 SHA-256" /></label>
        <p v-if="expected" role="status" :class="{error:expected.toLowerCase()!==data.sha256}">{{ !/^[a-f0-9]{64}$/i.test(expected)?'请核对摘要格式':expected.toLowerCase()===data.sha256?'与外部摘要一致':'与外部摘要不符，请核对账期和原始文件' }}</p>
        <p>下载原始 JSON，交授权人员离线复算。请将摘要和账单分开保管，勿在公共渠道转发。</p>
        <ElButton id="statement-download" :disabled="busy" @click="run('download')"><Download :size="15"/>下载冻结账单</ElButton>
      </template>
      <template v-else>
        <p>{{ data.reason || (data.canFreeze?'请核对明细后冻结本期账单。':'仅已结束且无处理中业务的账期可以冻结。') }}</p>
        <div class="line" v-if="confirm">
          <b>冻结 {{ data.month }} 后无法改写，请确认。</b>
          <div><ElButton @click="confirm=false">取消</ElButton>
            <ElButton id="statement-confirm" type="primary" :disabled="busy" @click="run('freeze')">确认冻结</ElButton>
          </div>
        </div>
        <ElButton v-else-if="data.canFreeze" type="primary" id="statement-freeze" :disabled="busy" @click="confirm=true">冻结本期账单</ElButton>
      </template>
    </template>
  </section>
</template>

<style scoped>
.panel{padding:20px 24px;min-width:0;overflow-wrap:anywhere}
.line{display:flex;align-items:center;gap:10px;flex-wrap:wrap;justify-content:space-between}
.summary{background:#edf7f3;padding:14px;border-radius:8px;margin:12px 0}
h2{font-size:16px}
p,small{color:var(--muted);font-size:13px;margin:12px 0;line-height:1.6}
code{color:var(--teal);user-select:all}
input{width:100%;border:1px solid #c3d6d1;border-radius:8px;margin-top:6px;padding:9px 10px;font-size:14px}
.error{color:#a24027}
@media(max-width:600px){.panel{padding:15px}}
</style>
