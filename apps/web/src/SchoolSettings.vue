<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElButton, ElMessage, ElMessageBox } from 'element-plus'
import { Check, Soup, CalendarDays, ShoppingBasket, Wallet } from '@lucide/vue'
import { errorText, request } from './api'
import { change, extensions, preset, validModules, type Modules, type Extension } from '../../shared/school-modules'
const emit = defineEmits<{saved:[config:Modules];handover:[]}>()
const items = [
  {key:'food', name:'校园食安', icon:Soup, text:'反馈、自查、公示与整改。关闭时同时停用新增陪餐排班。'},
  {key:'meals', name:'陪餐管理', icon:CalendarDays, text:'陪餐排班、履职记录和督办。开启后同时启用校园食安。'},
  {key:'budgets', name:'预算管理', icon:Wallet, text:'年度预算、部门和项目额度。关闭时同时停用新增采购。'},
  {key:'purchases', name:'事前采购', icon:ShoppingBasket, text:'申请、预占、验收与对账。自动启用预算，食堂采购还需校园食安。'},
] as const
const saved=ref<Modules>(), draft=ref<Modules>(), busy=ref(false), error=ref('')
const count=computed(()=>extensions.filter(k=>draft.value?.[k]).length)
const dirty=computed(()=>extensions.some(k=>draft.value?.[k]!==saved.value?.[k]))
async function load(body?:Modules) {
  if(busy.value) return
  busy.value=true
  error.value=''
  try {
    const result=await request<Modules>(body?'admin/modules':'auth/modules',body)
    if(!validModules(result)) throw Error('未能确认学校模块配置，请刷新。')
    saved.value=result
    draft.value={...result}
    emit('saved',result)
    if(body) ElMessage.success('已更新学校模块，其他用户刷新工作台后可见')
  } catch(e){error.value=errorText(e)}
  finally {busy.value=false}
}
function toggle(key:Extension){if(draft.value) draft.value=change(draft.value,key)}
async function save(){
  const value=draft.value
  if(!value || !dirty.value) return
  const changes=items.filter(i=>value[i.key]!==saved.value?.[i.key]).map(i=>(value[i.key]?'开启':'关闭')+i.name)
  if(await ElMessageBox.confirm(changes.join('，')+'。已有审批和预算约束将继续执行。','更新全校可用服务？',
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
    <header><h2>学校可用服务</h2><span v-if="saved">当前版本 V{{ saved.version }}</span>
      <ElButton :disabled="busy" @click="load()">重新加载</ElButton></header>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <template v-if="draft">
      <div class="presets">
        <button id="choose-core" :disabled="busy" :aria-pressed="count===0" @click="draft=preset(draft.version,false)">核心版<span>六项日常办公服务</span></button>
        <button id="choose-extended" :disabled="busy" :aria-pressed="count===4" @click="draft=preset(draft.version,true)">扩展版<span>核心服务和四项扩展服务</span></button>
      </div>
      <p class="fixed"><Check :size="17" />始终保留　经费报账、请假、报修、行政通知、会议签到、场馆预约</p>
      <h3>按需开通 · 已选 {{ count }} 项</h3>
      <button v-for="i in items" :id="'module-'+i.key" :key="i.key" class="option" role="switch" :aria-checked="draft[i.key]" :disabled="busy" @click="toggle(i.key)">
        <component :is="i.icon" :size="22"/><span>{{ i.name }}<small>{{ i.text }}</small></span><b>{{ draft[i.key]?'开启':'关闭' }}</b>
      </button>
      <p>关闭后不再开放新业务。已发起事项仍可从待办和申请记录处理。已发布的预算持续约束报账，需调整额度或新增年度时请重新开启。</p>
      <ElButton v-if="!saved?.food || !saved?.meals" id="module-handover" :disabled="busy" @click="emit('handover')">食安岗位交接与已有排班</ElButton>
      <footer><span>{{ dirty?'尚未发布':'已与服务器同步' }}</span><ElButton :disabled="!dirty||busy" @click="draft=saved">撤销修改</ElButton>
        <ElButton id="save-modules" type="primary" :loading="busy" :disabled="!dirty" @click="save">发布配置</ElButton></footer>
    </template>
  </section>
</template>
<style scoped>
.modules {max-width:920px;padding:26px;color:#1b3641}
header,footer,.option,.fixed {display:flex;align-items:center;gap:16px}
header span,footer span,.modules p,small {color:#57717e;font-size:14px;line-height:1.7}
header h2,footer span,.option span {text-align:left}
header h2,footer span {margin-right:auto}
.presets {display:grid;grid-template-columns:1fr 1fr;gap:14px;margin:24px 0 14px}
.presets button {padding:18px;background:white;border:1px solid #d7e2e2;border-radius:12px;text-align:left;font-size:18px;font-weight:700;color:inherit}
.presets span,small {display:block;font-size:13px;font-weight:400;margin-top:5px}
.presets button[aria-pressed=true] {background:#e7f7f1;border-color:#097967;color:#006658}
.fixed {margin-bottom:20px}
.option {border-top:1px solid #e3ebeb;text-align:left;width:100%;padding:17px 0;color:inherit;background:transparent;font-size:15px;font-weight:600}
.option svg {color:#067564;flex-shrink:0}
.option b {margin-left:auto;flex-shrink:0;border-radius:22px;background:#ebeff2;padding:7px 16px;font-size:13px;color:#647783}
.option[aria-checked=true] b {background:#007466;color:white}
.option:hover {background:#f6fafa}
footer {border-top:1px solid #e3ebeb;padding-top:19px;margin-top:22px;gap:6px;flex-wrap:wrap}
</style>
