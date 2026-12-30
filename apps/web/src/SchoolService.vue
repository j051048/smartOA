<script setup lang="ts">
import {computed,nextTick,onScopeDispose,ref,shallowRef} from 'vue'
import {ElButton} from 'element-plus'
import {ArrowUpRight,CalendarClock,ChevronLeft,ChevronRight,Headset,MessagesSquare,Plus,RefreshCw,ShieldCheck,Star,Wallet} from '@lucide/vue'
import {request,errorText} from './api'
import {createReadGuard} from './scoped-read'
import {points} from './school-billing'
import {beijing,grantStates,servicePath,states,type Selection,type Status} from './school-service'
import SchoolServiceEditor from './SchoolServiceEditor.vue'

defineEmits<{billing:[]}>()
const data=shallowRef<Status>(),selected=ref(0),loading=ref(false),error=ref('')
const board=computed(()=>data.value?.board)
const local=computed(()=>data.value?.balance)
const page=computed(()=>board.value?.page??1)
const current=computed(()=>board.value?.tickets.find(x=>x.id===selected.value)??board.value?.tickets[0])
const pending=computed(()=>board.value?.grants.filter(g=>g.state==='pending').length??0)
const grants=computed(()=>[...board.value?.grants??[]].sort((a,b)=>Number(b.state==='pending')-Number(a.state==='pending')))
const tab=ref<'tickets'|'grants'>('tickets')
const editor=ref<InstanceType<typeof SchoolServiceEditor>>(),target=shallowRef<Selection>()
const detail=ref<HTMLElement>(),thread=ref<HTMLElement>()
const guard=createReadGuard()
async function latest() {
  await nextTick()
  if(thread.value)thread.value.scrollTop=thread.value.scrollHeight
}
async function load(pageNo=page.value) {
  if(loading.value)return
  loading.value=true
  error.value=''
  const read=guard.begin()
  try{
    const value=await request<Status>(servicePath+'?page='+pageNo,undefined,undefined,read.signal)
    if(!guard.accepts(read))return
    data.value=value
    await latest()
  }catch(e){
    if(guard.accepts(read)){data.value=undefined;error.value=errorText(e)}
  }finally{if(guard.accepts(read))loading.value=false}
}
async function select(id:number){
  selected.value=id
  await latest()
  if(window.innerWidth<=920)detail.value?.scrollIntoView({block:'start'})
}
async function saved(id:number){
  if(tab.value==='tickets')selected.value=id
  target.value=undefined
  await load(tab.value==='tickets'?1:page.value)
}
async function canLeave(){return await (editor.value?.canLeave()??true)}
defineExpose({canLeave})
void load()
onScopeDispose(guard.cancel)
</script>

<template>
  <div id="school-service" :aria-busy="loading">
    <header class="panel heading">
      <div class="row">
        <h1><Headset :size="22"/>客户服务</h1>
        <span v-if="data" class="status" :class="{warn:!data.connected}">{{ data.connected?'已连接':data.configured?'连接中断':'未接入' }}</span>
        <button id="service-refresh" class="link push" :disabled="loading" @click="load()"><RefreshCw :size="15" :class="{spin:loading}"/>刷新</button>
        <ElButton v-if="board" id="service-new" type="primary" :disabled="loading" @click="target={action:'create'}"><Plus :size="17"/>新建工单</ElButton>
      </div>
      <p class="muted">查看售后进度，确认运维人员和服务时间。所有时间均为北京时间。</p>
    </header>
    <p v-if="error" role="alert" class="panel warning">{{error}}</p>
    <p v-if="loading && !data" class="panel muted">正在获取服务记录…</p>
    <template v-if="data">
      <section class="panel info">
        <article>
          <h2><Wallet :size="18"/>本月可用积分<button class="link push" @click="$emit('billing')">授权与充值<ArrowUpRight :size="15"/></button></h2>
          <div class="row" v-if="local">
            <b>{{ points(local.available) }}</b><small>/ {{ points(local.quota) }}</small>
            <span v-if="local.low" class="status warn">余额不足 · 剩余不超过 10%</span>
          </div>
          <p v-else>本月暂无正式积分额度</p>
        </article>
        <article>
          <h2><CalendarClock :size="18"/>合同续费提醒</h2>
          <p v-if="!board">连接后可查询续费日期</p>
          <p v-else-if="!board.renewals.length">暂无临近到期的合同</p>
          <template v-else>
            <div v-for="(item,i) in board.renewals" :key="i" class="row">
              <b>{{item.toMonth}}</b>
              <span class="status warn">{{item.stage}}</span>
              <small v-if="item.daysLeft<0">已到期 {{ -item.daysLeft }} 天</small>
              <small v-else-if="item.daysLeft>0">还剩 {{ item.daysLeft }} 天</small>
            </div>
          </template>
        </article>
      </section>
      <section v-if="!board" class="panel empty">
        <Headset :size="32"/>
        <h2>{{data.configured?'暂时无法连接客户服务':'暂未接入客户服务'}}</h2>
        <p>{{data.configured?'请稍后刷新，若仍无法连接，请联系交付人员检查网络和学校凭据。':'请联系交付人员在学校服务器上启用客户服务。'}}</p>
        <p>本地办公功能可继续使用。</p>
      </section>
      <template v-else>
        <section class="panel activity">
          <div class="row tabs" role="group" aria-label="服务记录">
            <button id="service-tickets" :aria-pressed="tab==='tickets'" @click="tab='tickets';latest()"><MessagesSquare :size="17"/>售后工单 {{board.total}}</button>
            <button id="service-grants" :aria-pressed="tab==='grants'" @click="tab='grants'"><ShieldCheck :size="17"/>运维授权<span v-if="pending" class="status warn">{{pending}} 待确认</span></button>
          </div>
          <template v-if="tab==='tickets'">
            <div v-if="!current" class="empty">
              <MessagesSquare :size="32"/><h2>暂无工单</h2>
              <p>需要协助时，请新建工单并描述问题。</p>
            </div>
            <div v-else class="split">
              <div class="list">
                <button v-for="t in board.tickets" :id="'issue-'+t.id" :key="t.id" :aria-pressed="current.id===t.id" @click="select(t.id)">
                  <span class="row"><small>#{{t.id}}</small><span class="urgent" v-if="t.priority==='high'">紧急</span>
                    <span class="status push" :class="{warn:t.state==='resolved'}">{{states[t.state]}}</span>
                  </span>
                  <b>{{t.title}}</b><small>更新于 {{ beijing(t.updatedAt) }}</small>
                </button>
                <div v-if="board.total>board.size" class="row pages">
                  <button :disabled="loading || page<=1" aria-label="上一页" @click="load(page-1)"><ChevronLeft :size="17"/></button>
                  {{page}} / {{Math.ceil(board.total/board.size)}}
                  <button :disabled="loading || page*board.size>=board.total" aria-label="下一页" @click="load(page+1)"><ChevronRight :size="17"/></button>
                </div>
              </div>
              <article class="detail" ref="detail">
                <h2>#{{current.id}}　{{ current.title }}</h2>
                <p>提交于 {{beijing(current.createdAt)}} · {{states[current.state]}}</p>
                <p v-if="current.messages.length===25">此处显示原始描述和最近 24 条消息。</p>
                <div ref="thread" class="thread" aria-label="处理记录" tabindex="0">
                  <div v-for="(item,i) in current.messages" :key="i" class="message" :class="{school:item.side==='school'}">
                    <small>{{item.side==='school'?'校方':'服务方'}}　{{beijing(item.createdAt)}}</small>
                    <div>{{ item.text }}</div>
                  </div>
                </div>
                <div v-if="current.rating" class="rating">
                  <b class="row"><Star :size="16" fill="currentColor"/>{{current.rating}} 分 · 已评价</b>{{current.comment}}
                </div>
                <div class="row" v-if="current.state!=='closed'">
                  <ElButton id="service-reply" :disabled="loading" @click="target={action:'reply',issue:current}">{{current.state==='resolved'?'退回继续处理':'补充反馈'}}</ElButton>
                  <ElButton id="service-rate" v-if="current.state==='resolved'" :disabled="loading" type="primary" @click="target={action:'rate',issue:current}">确认解决并评价</ElButton>
                </div>
              </article>
            </div>
          </template>
          <template v-else>
            <div v-if="!grants.length" class="empty"><ShieldCheck :size="32"/><h2>暂无运维授权申请</h2></div>
            <article class="grant" v-for="g in grants" :key="g.id">
              <div class="row"><h2>{{g.scope==='upgrade'?'版本升级':'健康巡检'}} · {{ g.minutes }} 分钟</h2>
                <span class="status" :class="{warn:g.state==='pending'}">{{ grantStates[g.state] }}</span>
                <small class="push">授权 #{{g.id}} · 关联工单 #{{g.ticket}} {{g.title}}</small>
              </div>
              <div class="row"><b>{{ g.requester }}（{{g.operator}}）</b><span>{{g.reason}}</span></div>
              <p v-if="g.scope==='upgrade'">目标版本 {{g.release}} · 序号 {{g.sequence}} · {{g.mode==='docker'?'容器升级':'仅更新文件'}} · {{g.dispatchId}}</p>
              <p v-if="g.startsAt">授权时间 {{beijing(g.startsAt)}} 至 {{beijing(g.endsAt)}}</p>
              <p v-else-if="g.state==='pending'">请在 {{beijing(g.expiresAt)}} 前确认</p>
              <p v-if="g.decisionNote">校方意见　{{g.decisionNote}}</p>
              <div class="row" v-if="g.state==='pending'">
                <ElButton :disabled="loading" type="primary" :id="'approve-'+g.id" @click="target={action:'approve',grant:g}">确认时间与授权</ElButton>
                <ElButton :disabled="loading" :id="'deny-'+g.id" @click="target={action:'deny',grant:g}">拒绝</ElButton>
              </div>
              <ElButton v-if="g.state==='approved'" :disabled="loading" :id="'revoke-'+g.id" @click="target={action:'revoke',grant:g}">撤回授权</ElButton>
            </article>
            <p v-if="grants.length" class="note">仅显示最近 50 条申请。校方同意后仍需服务方复核，已开始执行的任务无法撤回。</p>
          </template>
        </section>
        <p>学校服务器启动 5 分钟后、每 30 分钟及页面刷新时，同步本月正式积分额度、余额和采集时间。工单与授权记录由服务方保存。</p>
      </template>
    </template>
    <SchoolServiceEditor v-if="target" ref="editor" :target="target" @closed="target=undefined" @saved="saved"/>
  </div>
</template>

<style scoped>
#school-service{display:grid;gap:16px;grid-template-columns:minmax(0,1fr);overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.panel{padding:20px 22px}
.row,h1,h2,.tabs button,.link{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
h1,h2{font-size:18px;letter-spacing:0;color:#194a45;margin:0}
h2{font-size:15px}
.heading p{margin-top:8px}
p,small{color:var(--muted);font-size:13px;line-height:1.6;margin:0}
.push{margin-left:auto}
.link{color:var(--teal);font-size:13px;gap:4px;font-weight:600}
.status{background:#e4f5f0;color:#046754;padding:4px 9px;border-radius:7px;font-size:12px;min-height:0}
.status:not(.push){margin-left:0}
.status.warn{background:#fff0d5;color:#894309}
.urgent,.warning{color:#a93824}
.info{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px;background:linear-gradient(108deg,#edfaf6,#fff)}
.info article{display:grid;gap:10px;align-content:start}
.info article+article{border-left:1px solid var(--line);padding-left:24px}
.info b{font-size:21px;color:#174b44}
.activity{padding:0;overflow:hidden}
.tabs{border-bottom:1px solid var(--line);padding:0 20px;gap:24px}
.tabs button{font-weight:600;font-size:14px;gap:6px;min-height:54px;border-bottom:3px solid transparent}
.tabs button[aria-pressed=true]{color:var(--teal);border-color:currentColor}
.split{display:grid;grid-template-columns:minmax(235px,32%) minmax(0,1fr)}
.list{border-right:1px solid var(--line);max-height:600px;overflow:auto}
.list>button{width:100%;display:grid;gap:6px;text-align:left;padding:13px 20px;border-left:3px solid transparent;border-bottom:1px solid var(--line);overflow-wrap:anywhere}
.list>button:hover,.list>button[aria-pressed=true]{background:#eff9f7;border-left-color:var(--teal)}
.list>button>b{font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pages{justify-content:center;padding:10px;font-size:13px}
.pages button{padding:5px}
button:disabled{opacity:.55}
.detail,.grant{display:grid;align-content:start;gap:10px;padding:22px;grid-template-columns:minmax(0,1fr)}
.detail{scroll-margin-top:80px}
.thread{display:grid;gap:14px;max-height:350px;overflow-y:auto;padding:14px 0;grid-template-columns:minmax(0,1fr)}
.message{display:grid;justify-items:start;gap:4px}
.message div{border-radius:10px;padding:11px 14px;background:#f2f5f7;white-space:pre-wrap;max-width:90%;line-height:1.6}
.school{justify-items:end}.school div{background:#e1f4ee}
.rating{white-space:pre-wrap;border-top:1px solid var(--line);padding-top:14px}
.rating b{color:#a76a12;margin-bottom:6px}
.grant{border-bottom:1px solid var(--line);justify-items:start}
.grant>.row{width:100%}
.note{padding:12px 22px}
.empty{display:grid;gap:10px;padding:48px 16px;justify-items:center;text-align:center;color:var(--teal)}
.row :deep(.el-button + .el-button){margin-left:0}
@media(max-width:920px){
  .split{grid-template-columns:minmax(0,1fr)}
  .list{max-height:240px;border-right:0;border-bottom:1px solid var(--line)}
}
@media(max-width:650px){
  .info{grid-template-columns:minmax(0,1fr);gap:12px}
  .info article+article{border:none;border-top:1px solid var(--line);padding:12px 0 0}
  .heading,.info,.grant,.detail{padding:15px}
  .tabs{padding:0 14px;gap:0 14px}.grant small{margin-left:0}
  .tabs button{font-size:13px}
}
</style>
