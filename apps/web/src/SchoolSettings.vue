<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { ElButton, ElMessage, ElMessageBox } from 'element-plus'
import { Check, Soup, CalendarDays, ShoppingBasket, Wallet } from '@lucide/vue'
import { ApiError, errorText, request } from './api'
import { change, extensions, preset, validModules, type Modules, type Extension } from '../../shared/school-modules'
const emit = defineEmits<{saved:[config:Modules];handover:[]}>()
const items = [
  {key:'food', name:'校园食安', icon:Soup, text:'反馈、自查、公示与整改。关闭时同时停用新增陪餐排班。'},
  {key:'meals', name:'陪餐管理', icon:CalendarDays, text:'陪餐排班、履职记录和督办。开启后同时启用校园食安。'},
  {key:'budgets', name:'预算管理', icon:Wallet, text:'年度预算、部门和项目额度。关闭时同时停用新增采购。'},
  {key:'purchases', name:'事前采购', icon:ShoppingBasket, text:'申请、预占、验收与对账。自动启用预算，食堂采购还需校园食安。'},
] as const
const saved=ref<Modules>(), draft=ref<Modules>(), error=ref('')
const operation=ref<'read'|'publish'>()
const busy=computed(()=>!!operation.value)
const stale=ref(false)
const alert=ref<HTMLElement>()
const count=computed(()=>extensions.filter(k=>draft.value?.[k]).length)
const published=computed(()=>items.filter(i=>saved.value?.[i.key]).map(i=>i.name))
const changes=computed(()=>items.filter(i=>draft.value?.[i.key]!==saved.value?.[i.key])
  .map(i=>(draft.value?.[i.key]?'开启':'关闭')+i.name))
const dirty=computed(()=>changes.value.length>0)
async function load(body?:Modules) {
  if(busy.value) return
  operation.value=body?'publish':'read'
  error.value=''
  try {
    const result=await request<Modules>(body?'admin/modules':'auth/modules',body)
    if(!validModules(result) || (body && extensions.some(k=>body[k]!==result[k]))) {
      throw new ApiError('服务返回的模块配置与预期不符。',true)
    }
    stale.value=false
    saved.value=result
    draft.value={...result}
    emit('saved',result)
    if(body) ElMessage.success('已更新学校模块，其他用户刷新工作台后可见')
  } catch(e){
    const message=errorText(e).replace(/。?$/,'。')
    if(!body || !(e instanceof ApiError) || e.disconnected || !e.status || message.includes('配置已在其他窗口更新')){
      stale.value=true
      error.value=(body?'无法确认当前生效的配置。':'读取配置失败。')+message+' 请重新加载核对。'
    } else {
      error.value='本次修改未发布。'+message
      if(body.food && !saved.value?.food && message.includes('食堂名册')){
        error.value+=saved.value?.budgets?' 预算管理已开启，无需重复发布。'
          :' 如需先开通预算，请点击「撤销修改」，只选「预算管理」，再点击「发布配置」并确认。'
      }
    }
    await nextTick()
    alert.value?.scrollIntoView({block:'nearest'})
  } finally {operation.value=undefined}
}
function edit(next:Modules){
  if(extensions.every(key=>draft.value?.[key]===next[key])) return
  if(!stale.value) error.value=''
  draft.value=next
}
function toggle(key:Extension){if(draft.value) edit(change(draft.value,key))}
async function save(){
  const value=draft.value
  if(!value || !dirty.value) return
  if(await ElMessageBox.confirm(changes.value.join('，')+'。已有审批和预算约束将继续执行。','更新全校可用服务？',
    {confirmButtonText:'确认发布', cancelButtonText:'继续修改'}).catch(()=>false)) await load(value)
}
async function canLeave(){
  return !busy.value && (!dirty.value || !!(await ElMessageBox.confirm('未发布的模块调整将丢失。','放弃修改？').catch(()=>false)))
}
defineExpose({canLeave})
onMounted(()=>load())
</script>
<template>
  <section class="panel modules" id="school-modules">
    <header><h2>学校可用服务</h2>
      <ElButton :disabled="busy" :loading="operation==='read'" @click="load()">重新加载</ElButton></header>
    <template v-if="draft && saved">
      <div class="publication" role="status" aria-atomic="true">
        <p :class="{uncertain:stale}"><strong>{{ stale?'上次确认':'当前已发布' }} · V{{ saved.version }}</strong>
          {{ published.length?'核心服务和'+published.join('、'):'仅核心服务' }}</p>
        <p v-if="stale" class="uncertain">请重新加载，核对当前生效的服务。</p>
        <p v-else-if="dirty" class="pending">{{ changes.length }} 项修改待发布。点击「发布配置」并确认后，修改才会生效。</p>
      </div>
      <div class="presets">
        <button id="choose-core" :disabled="busy" :aria-pressed="count===0" @click="edit(preset(draft.version,false))">核心版<span>六项日常办公服务</span></button>
        <button id="choose-extended" :disabled="busy" :aria-pressed="count===4" @click="edit(preset(draft.version,true))">扩展版<span>核心服务和四项扩展服务</span></button>
      </div>
      <p class="fixed"><Check :size="17" />始终保留　经费报账、请假、报修、行政通知、会议签到、场馆预约</p>
      <h3>扩展服务 · {{ dirty?'草稿已选':'已选' }} {{ count }} 项</h3>
      <button v-for="i in items" :id="'module-'+i.key" :key="i.key" class="option" role="switch" :aria-checked="draft[i.key]" :disabled="busy" @click="toggle(i.key)">
        <component :is="i.icon" :size="22"/><span>{{ i.name }}<small>{{ i.text }}</small>
          <small v-if="i.key==='food' && draft.food && !saved.food" class="warn">开通前请在学校食堂名册中登记至少一间食堂。</small>
        </span>
        <b v-if="stale" class="pending">草稿{{ draft[i.key]?'开启':'关闭' }}</b>
        <b v-else-if="draft[i.key]!==saved[i.key]" class="pending">{{ draft[i.key]?'待开启':'待关闭' }}</b>
        <b v-else>{{ draft[i.key]?'已开启':'已关闭' }}</b>
      </button>
      <p>关闭后不再开放新业务。已发起事项仍可从待办和申请记录处理。已发布的预算持续约束报账，需调整额度或新增年度时请重新开启。</p>
      <ElButton v-if="!saved?.food || !saved?.meals" id="module-handover" :disabled="busy" @click="emit('handover')">食安岗位交接与已有排班</ElButton>
      <footer><span>{{ stale?'请重新加载核对':dirty?changes.length+' 项修改待发布':'已与发布版本一致' }}</span>
        <ElButton :disabled="!dirty||busy" @click="edit({...saved})">撤销修改</ElButton>
        <ElButton id="save-modules" type="primary" :loading="operation==='publish'" :disabled="!dirty||busy" @click="save">发布配置</ElButton></footer>
    </template>
    <p v-if="error" ref="alert" class="failure" role="alert">{{ error }}</p>
  </section>
</template>
<style scoped>
.modules {max-width:920px;padding:26px;color:#1b3641}
header,footer,.option,.fixed {display:flex;align-items:center;gap:16px}
footer span,.modules p,small {color:#57717e;font-size:14px;line-height:1.7}
header h2,footer span,.option span {text-align:left}
header h2,footer span {margin-right:auto}
.publication {margin-top:18px;overflow:hidden;border-radius:9px}
.publication p,.modules .failure {padding:10px 14px;background:#edf8f4;color:#126455}
.publication strong {display:inline-block;margin-right:8px}
.modules .failure {margin-top:12px;background:#fff0eb;color:#9c321c;border-radius:9px;overflow-wrap:anywhere}
.presets {display:grid;grid-template-columns:1fr 1fr;gap:14px;margin:14px 0}
.presets button {padding:18px;background:white;border:1px solid #d7e2e2;border-radius:12px;text-align:left;font-size:18px;font-weight:700;color:inherit}
.presets span,small {display:block;font-size:13px;font-weight:400;margin-top:5px}
.presets button[aria-pressed=true] {background:#e7f7f1;border-color:#097967;color:#006658}
.fixed {margin-bottom:20px}
.option {border-top:1px solid #e3ebeb;text-align:left;width:100%;padding:17px 0;color:inherit;background:transparent;font-size:15px;font-weight:600}
.option svg {color:#067564;flex-shrink:0}
.option .warn {color:#86500b}
.option b {margin-left:auto;flex-shrink:0;border-radius:22px;background:#ebeff2;padding:7px 16px;font-size:13px;color:#647783}
.option[aria-checked=true] b {background:#007466;color:white}
.modules .publication .uncertain,.modules .pending,.option[aria-checked=true] b.pending {background:#fff4dd;color:#86500b}
.option:hover {background:#f6fafa}
footer {border-top:1px solid #e3ebeb;padding-top:19px;margin-top:22px;gap:6px;flex-wrap:wrap}
@media(max-width:540px){
  .modules {padding:16px}
  .presets,.option {gap:10px}
  .presets button {padding:12px;font-size:16px}
  .option b {padding:6px 10px}
  footer span {width:100%}
}
</style>
