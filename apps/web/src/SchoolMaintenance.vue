<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { ElMessageBox, ElMessage, ElButton } from 'element-plus'
import { CalendarClock, RefreshCw, Archive } from '@lucide/vue'
import { request, errorText } from './api'
import { localTime } from './office'
import RuntimeHealth from './RuntimeHealth.vue'
import DeliveryStatus from './DeliveryStatus.vue'

type Totals={uploads:number; bytes:number; previews:number; sessions:number}
type Report=Totals & {retentionDays:number; purgeEnabled:boolean; bookings:number;
  last:(Totals & { automatic:boolean; dryRun:boolean; createdAt:string }) | null}
const data=ref<Report>(), busy=ref(false), error=ref(''), previewed=ref(false)
const labels={preview:'已记录试算结果，未删除数据',sync:'已检查到期预约',apply:'清理批次已完成，请核对剩余数量'}
function size(n:number){
  if(n<1024) return n+' B'
  return n<1048576 ? (n/1024).toFixed(1)+' KB' : (n/1048576).toFixed(1)+' MB'
}
async function load(action?:keyof typeof labels){
  if(busy.value) return
  busy.value=true
  try{
    if(action==='apply' && (!data.value?.purgeEnabled || !previewed.value ||
      !await ElMessageBox.confirm('将重新核对引用并永久清理一批过期数据。请确认学校已核定保留期，且备份可恢复。','确认清理临时数据？',
        {confirmButtonText:'确认清理',cancelButtonText:'取消',type:'warning'}).catch(()=>false))) return
    previewed.value=false
    error.value=''
    data.value=await request<Report>('admin/maintenance',action?{action}:undefined)
    previewed.value=action==='preview'
    if(action) ElMessage.success(labels[action])
  }catch(e){ error.value=errorText(e); data.value=undefined }
  finally{busy.value=false}
}
defineExpose({busy})
onMounted(()=>load())
</script>
<template>
  <DeliveryStatus />
  <RuntimeHealth />
  <section id="maintenance" class="panel">
    <header>
      <h2><CalendarClock :size="19"/>到期预约</h2>
      <button class="text-link" :disabled="busy" @click="load()"><RefreshCw :size="15" :class="{spin:busy}"/>刷新</button>
    </header>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <template v-if="data">
      <p>约每分钟更新一批。开始时间已过的待审或退回预约标为已过期，使用时段结束的已批预约标为已结束。</p>
      <div class="line">
        <b>待更新 {{ data.bookings }} 条</b>
        <ElButton id="sync-venues" :disabled="busy" @click="load('sync')">同步预约状态</ElButton>
      </div>
      <hr/>
      <header><h2><Archive :size="19"/>临时数据</h2>
        <strong :class="{active:data.purgeEnabled}">{{ data.purgeEnabled?'已启用自动清理':'仅试算 · 不删除' }}</strong>
      </header>
      <p>当前保留期 {{ data.retentionDays }} 天。每天北京时间 03:15 运行，单批最多清理 100 份闲置上传及关联预审、500 条过期会话。保留期和清理开关由部署人员按校方核定结果设置。</p>
      <div class="totals">
        <div>闲置上传<b>{{ data.uploads }} 份</b></div><div>文件大小<b>{{ size(data.bytes) }}</b></div>
        <div>关联预审<b>{{ data.previews }} 条</b></div><div>过期会话<b>{{ data.sessions }} 条</b></div>
      </div>
      <p>草稿、退回单、归档及其他业务引用的文件均保留。识别中、近期更新、有人工修改或关联调用记录的预审也会保留。</p>
      <div class="line">
        <ElButton id="preview-cleanup" type="primary" :disabled="busy" @click="load('preview')">试算并记录</ElButton>
        <ElButton v-if="data.purgeEnabled" id="apply-cleanup" type="danger" plain
          :disabled="busy || !previewed || !(data.uploads || data.sessions)" @click="load('apply')">清理一批</ElButton>
      </div>
      <div id="maintenance-log" role="status">
        <template v-if="data.last">
          <b>最近一次{{ data.last.automatic?'自动':'手动' }}{{ data.last.dryRun?'试算':'清理' }}</b>　{{ localTime(data.last.createdAt) }}
          <p>上传 {{ data.last.uploads }} 份（{{ size(data.last.bytes) }}） · 预审 {{ data.last.previews }} 条 · 会话 {{ data.last.sessions }} 条</p>
        </template>
        <template v-else>暂无试算或清理记录</template>
      </div>
    </template>
  </section>
</template>
<style scoped>
.panel{padding:24px}
header,.line{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
header h2,.line b{margin-right:auto}
strong{color:var(--teal);background:#e6f6f1;padding:6px 12px;border-radius:16px;font-size:13px}
strong.active{color:#99551c;background:#fff2de}
hr{border:none;border-top:1px solid var(--line);margin:24px 0}
p{margin:12px 0}
.totals{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:20px 0}
.totals div,#maintenance-log{background:#f6f9f9;color:var(--muted);border-radius:10px;padding:18px}
.totals b{display:block;color:#143b42;font-size:22px;margin-top:8px}
#maintenance-log{margin-top:20px}
#maintenance-log p{margin:6px 0 0}
@media(max-width:780px){.totals{grid-template-columns:1fr 1fr}.panel{padding:16px}}
</style>
