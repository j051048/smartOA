<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, ref, shallowRef } from 'vue'
import { ElButton, ElMessage } from 'element-plus'
import { Printer, FileDown, ShieldCheck, FolderArchive } from '@lucide/vue'
import { ApiError, downloadFrozenOriginal, downloadPackage, errorText, request, sessionGeneration } from './api'
import { localTime, type Claim } from './office'
import { formatAmount, categories, approvalPath } from './reimbursement'
import { uppercaseAmount } from './archival'
import { signLabel } from '../../shared/claim-flow'
import { qrImage } from './meeting-qr'
import { approvedRecords, readEvidence, validateSheet, type ArchiveEvidence, type Part, type Sheet } from './archive-evidence'

const ArchiveSnapshot = defineAsyncComponent(()=>import('./ArchiveSnapshot.vue'))
const ArchiveSettlement = defineAsyncComponent(()=>import('./ArchiveSettlement.vue'))
const includeSettlement = ref(false)
const props=defineProps<{claim:Claim; finance:boolean}>()
const sheet = shallowRef<Sheet>()
const snapshot = shallowRef<ArchiveEvidence>()
const failure = ref('')
const damaged = computed(()=>snapshot.value?.state === 'damaged')
const c = computed(()=>sheet.value?.claim)
const records = computed(()=>c.value ? approvedRecords(c.value) : [])
const materials = computed(()=>{
  const labels = new Map<string,number>()
  for (const f of c.value?.attachments ?? []) labels.set(f.label,(labels.get(f.label)??0)+1)
  return [...labels].map(([label,n])=>label+' × '+n).join('、')
})
const qr = computed(()=>qrImage(location.origin+location.pathname+'#archive/'+c.value!.id+'/'+c.value!.archiveNo))
const status = ref('')
const controller = new AbortController()
onBeforeUnmount(()=>controller.abort())
function printSheet() { window.print() }
async function open(kind:'print'|'settlement'|'annotated'|'verify'|'package'|'original', part?:Part) {
  if(status.value) return
  if(kind!=='print' && !props.finance) return
  const {signal} = controller, generation = sessionGeneration()
  const valid = ()=>!signal.aborted && generation===sessionGeneration()
  failure.value=''
  status.value = kind==='package' ? '正在校验并打包' : '正在核对档案'
  try {
    const claim = props.claim
    if (kind==='verify') {
      const data = await readEvidence(claim,signal)
      if(valid()) snapshot.value=data
      return
    }
    if (kind==='package' || kind==='original') {
      const data = snapshot.value
      if (data?.state!=='sealed') return
      if (kind==='package') await downloadPackage(claim.id,data.archiveNo,signal)
      else if (part?.kind==='original' && data.parts.includes(part)) {
        await downloadFrozenOriginal(claim.id,part.no,part.name,signal)
      }
      return
    }
    const data=validateSheet(await request<Sheet>('claims/'+claim.id+'/archive-document',
      {kind:kind==='settlement'?'print':kind},'POST',signal),claim)
    if (!valid()) return
    const item=data.claim
    if (kind==='print') { includeSettlement.value=false; sheet.value=data; return }
    const verified = data.evidenceVersion===1 ? await readEvidence(item,signal) : null
    if(!valid()) return
    if(verified && (verified.state!=='sealed' || verified.sha256!==data.sha256)) throw new ApiError('电子档案校验未通过，请联系管理员核实。')
    if(kind==='settlement'){
      if(!verified)throw new ApiError('历史单据未保存快照，无法打印结算附录。')
      snapshot.value=verified
      includeSettlement.value=true
      sheet.value=data
      return
    }
    if(verified) snapshot.value=verified
    else ElMessage.warning('历史单据未保存快照，标注凭证依据现存材料生成。')
    const {annotated} = await import('./annotated-evidence')
    const {blob,missing}=await annotated(data,verified,signal,message=>status.value=message)
    if(!valid()) return
    const link=document.createElement('a')
    link.href=URL.createObjectURL(blob)
    link.download=item.archiveNo+'-标注凭证.pdf'
    link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),30000)
    if(missing.length) ElMessage.warning({message:'无可用预览，未导出：'+missing.join('、'),duration:10000})
  } catch(err) {
    if(!valid()) return
    failure.value=errorText(err)
    if(kind==='verify' || err instanceof ApiError && (err.status===409 || err.status===403)) snapshot.value=undefined
    ElMessage.error(failure.value)
  } finally { status.value='' }
}
</script>

<template>
  <section class="archive-docs" aria-label="电子档案">
    <div v-if="finance" class="archive-heading">
      <strong><FolderArchive :size="17"/>电子档案</strong>
      <span>{{ claim.archiveNo }} · 第 {{ claim.revision }} 版</span>
    </div>
    <div class="row-actions">
      <ElButton v-if="finance" id="archive-verify" type="primary" :disabled="!!status" @click="open('verify')">
        <ShieldCheck :size="16"/>{{ snapshot ? '重新校验' : '校验并查看档案' }}
      </ElButton>
      <ElButton id="archive-print" :disabled="!!status || damaged" @click="open('print')"><Printer :size="16"/>打印报销审批单</ElButton>
      <ElButton v-if="finance && snapshot?.state==='sealed'" id="archive-print-settlement" :disabled="!!status" @click="open('settlement')">连同结算附录打印</ElButton>
      <ElButton v-if="finance" id="archive-evidence" :disabled="!!status || damaged" @click="open('annotated')"><FileDown :size="16"/>导出标注凭证 PDF</ElButton>
      <span v-if="status" role="status">{{ status }}</span>
    </div>
    <p v-if="failure" role="alert">{{ failure }}</p>
    <ArchiveSnapshot v-if="finance && snapshot" :data="snapshot" :busy="!!status"
      @pack="open('package')" @original="open('original',$event)" />
    <p v-else-if="finance">查看归档时的票据、审核结论和制度版本，校验通过后可下载整单档案。</p>
  </section>
  <div v-if="finance" class="archive-boundary">以下为当前单据与审核跟进，可能包含归档后新增的记录。</div>
  <Teleport to="body">
    <div v-if="sheet && c" id="archive-preview" role="dialog" aria-modal="true" aria-label="报销审批单预览" @click.self="sheet=undefined">
      <div class="paper-actions">
        <ElButton @click="sheet=undefined">返回档案</ElButton>
        <ElButton type="primary" id="archive-print-button" @click="printSheet">打印 / 另存 PDF</ElButton>
      </div>
      <article class="approval-paper">
        <header><div>{{ sheet.school }}</div><h1>报销审批单</h1>
          <img :src="qr" alt="登录后核对归档记录" /></header>
        <div class="serial"><span>归档号　{{ c.archiveNo }}</span><span>报账号　{{ c.claimNo }}　·　第 {{ c.revision }} 版</span></div>
        <table>
          <colgroup><col style="width:17%"><col style="width:32%"><col style="width:17%"><col></colgroup>
          <tbody>
            <tr><th>报销部门</th><td>{{ c.unitName }}</td><th>经办人</th><td>{{ c.submitterName }}</td></tr>
            <tr><th>报销类别</th><td>{{ categories[c.category] }}</td><th>提交时间</th><td>{{ localTime(c.createdAt) }}</td></tr>
            <tr><th>经费项目</th><td colspan="3">{{ c.budget ? c.budget.projectName+'（'+c.budget.projectCode+'）' : '未关联项目' }}</td></tr>
            <tr><th>报销事由</th><td colspan="3"><b>{{ c.title }}</b><div v-if="c.description && c.description!==c.title">{{ c.description }}</div></td></tr>
            <tr><th>报销金额</th><td colspan="3"><strong>¥ {{ formatAmount(c.amountCents) }}</strong>　人民币{{ uppercaseAmount(c.amountCents) }}</td></tr>
            <tr><th>随附材料</th><td colspan="3">共 {{ c.attachments.length }} 份　{{ materials }}</td></tr>
          </tbody>
        </table>
        <h2>审批记录 <small v-if="c.flow">　{{ c.flow.ruleName }}<template v-if="c.flow.ruleVersion"> · V{{ c.flow.ruleVersion }}</template></small></h2>
        <table class="signatures">
          <colgroup><col style="width:17%"><col><col style="width:29%"></colgroup>
          <tbody><tr v-for="(r,i) in records" :key="i"><th>{{ signLabel(approvalPath[r.stage-1],r.kind) }}</th>
            <td><b>同意</b><div v-if="r.opinion && r.opinion!=='同意'">{{ r.opinion }}</div></td>
            <td>{{ r.actorName }}<br>{{ localTime(r.decidedAt) }}</td></tr></tbody>
        </table>
        <footer><b>已归档　{{ localTime(c.archivedAt!) }}</b>　·　{{ c.policyName }}　V{{ c.ruleVersion }}<br>
          <template v-if="sheet.evidenceVersion===1">归档快照 · SHA-256 前 16 位 {{ sheet.sha256.slice(0,16) }}　扫码登录核对电子档案。</template>
          <template v-else>历史单据未保存快照，依据现存资料重印。扫码登录核对归档记录。</template></footer>
      </article>
      <article v-if="finance && includeSettlement && snapshot?.state==='sealed'" class="approval-paper settlement-paper">
        <header>{{ sheet.school }}<h1>结算附录</h1></header>
        <div class="serial"><span>归档号　{{ c.archiveNo }}</span><span>报账号　{{ c.claimNo }}　·　第 {{ c.revision }} 版</span></div>
        <ArchiveSettlement :data="snapshot" print/>
        <footer>对应终审快照 SHA-256　{{ sheet.sha256 }}<br>附录反映查询时的结算状态，不计入终审快照指纹。</footer>
      </article>
    </div>
  </Teleport>
</template>

<style>
.archive-docs {margin:16px 0;border:1px solid #d7e6e3;border-radius:10px;padding:14px;overflow-wrap:anywhere}
.archive-docs .archive-heading,.archive-docs .row-actions,.archive-heading strong {display:flex;align-items:center;flex-wrap:wrap;gap:8px}
.archive-docs .archive-heading {justify-content:space-between;margin-bottom:12px}
.archive-heading strong {color:#12665a;font-size:15px}
.archive-docs .el-button {margin-left:0}
.archive-heading span,.archive-docs>p,.archive-boundary {color:#59706f;font-size:13px;line-height:1.65}
.archive-docs>p {margin:10px 0 0}
.archive-docs>p[role=alert] {color:#ad3232}
.archive-boundary {margin:18px 0 6px}
#archive-preview{position:fixed;inset:0;overflow:auto;z-index:10000;background:rgba(17,34,51,.62);padding:0 12px 32px}
.paper-actions{width:210mm;max-width:100%;margin:auto;padding:16px 0;display:flex;justify-content:flex-end;position:sticky;top:0;z-index:1}
.approval-paper{box-sizing:border-box;background:white;color:#172c3c;margin:auto;width:210mm;min-height:293mm;padding:15mm;font:10.5pt/1.6 "Microsoft YaHei",sans-serif;overflow-wrap:anywhere}
.approval-paper header{text-align:center;position:relative;padding:4mm 24mm 6mm}
.approval-paper header img{position:absolute;right:0;top:0;width:24mm;height:24mm}
.approval-paper h1{font:bold 21pt/1.5 "Microsoft YaHei",sans-serif;letter-spacing:5pt;margin:1mm 0}
.approval-paper h2{font:bold 12pt/1.5 "Microsoft YaHei",sans-serif;margin:6mm 0 2mm;break-after:avoid}
.approval-paper h2 small{font:normal 10pt/1.5 "Microsoft YaHei",sans-serif}
.approval-paper .serial{display:flex;justify-content:space-between;font-size:9pt;margin-bottom:2.5mm}
.approval-paper table{border-collapse:collapse;width:100%;table-layout:fixed}
.approval-paper :is(td,th){border:1px solid #425465;padding:2.6mm;white-space:pre-wrap;font-size:10.5pt;vertical-align:middle;text-align:left;color:inherit}
.approval-paper th{text-align:center;background:#edf3f6}
.approval-paper strong{font-size:13pt}
.approval-paper .signatures td{height:18mm}
.approval-paper tr,.approval-paper footer{break-inside:avoid}
.approval-paper footer{font-size:9pt;line-height:2;margin-top:5mm}
.settlement-paper{break-before:page;margin-top:6mm}
@media print {
  @page {size:A4;margin:14mm}
  html:has(#archive-preview),body:has(#archive-preview){overflow:visible!important;background:#fff!important;height:auto!important;width:auto!important;padding:0!important;margin:0!important}
  body:has(#archive-preview)>:not(#archive-preview),.paper-actions{display:none!important}
  #archive-preview{position:static;padding:0;overflow:visible;background:white}
  .approval-paper{padding:0;width:100%;min-height:0;print-color-adjust:exact}
}
</style>
