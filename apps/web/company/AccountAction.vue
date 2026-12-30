<script setup lang="ts">
import { computed,nextTick,onMounted,reactive,ref } from 'vue'
import { CircleAlert, Search, ShieldCheck, X } from '@lucide/vue'
import { points } from '../src/school-billing'
import { LoginRequired,money,rates,reason,request,roles,type PersonalAction,type View } from './company'

const p=defineProps<{draft:PersonalAction;v:View}>()
const emit=defineEmits<{close:[],logout:[],expired:[],saved:[data:View,message:string]}>()
const action=p.draft.action
const prev=p.draft.action==='staff'?p.draft.staff:undefined
const review=p.draft.action==='review'?p.draft.review:undefined
const contract=p.v.contracts.find(c=>c.contract===review?.contract&&c.schoolCode===review.schoolCode)
const rateSummary=contract?Object.entries(rates).map(([k,label])=>label+' '+contract[k as keyof typeof rates]+' 分').join(' · '):''
const school=p.v.schools.find(s=>s.schoolCode===review?.schoolCode)
const heading=review?'复核签发申请':action==='staff'?(prev?'修改员工权限':'新增员工'):p.v.me.mustChange?'首次登录请更改密码':'更改登录密码'
const form=reactive({username:prev?.username||'',name:prev?.name||'',role:prev?.role||'ops',
  allSchools:!!prev?.allSchools,schoolCodes:[...prev?.schoolCodes||[]],enabled:prev?.enabled??true})
const full=computed(()=>form.allSchools||form.role==='admin')
const search=ref(''),list=computed(()=>p.v.schools.filter(s=>(s.name+' '+s.schoolCode).toLowerCase().includes(search.value.trim().toLowerCase())))
const names=computed(()=>p.v.schools.filter(s=>form.schoolCodes.includes(s.schoolCode)).map(s=>s.name+'（'+s.schoolCode+'）'))
const password=ref(''),current=ref(''),repeat=ref(''),note=ref(''),decision=ref('')
const modal=ref<HTMLDialogElement>(),body=ref<HTMLDivElement>()
const busy=ref(false),confirm=ref(false),error=ref('')
function exit(){
  if(busy.value)return
  if(confirm.value){confirm.value=false;return}
  if(p.v.me.mustChange)emit('logout')
  else emit('close')
}
onMounted(()=>modal.value?.showModal())
function check(){
  if(password.value&&(password.value.length<16||password.value.trim()!==password.value))
    throw Error('密码至少 16 个字符，首尾不能包含空白。')
  if(action==='password'){
    if(password.value!==repeat.value)throw Error('两次输入的新密码不一致。')
    if(password.value===current.value)throw Error('新密码与原密码相同。')
  }

}
async function submit(){
  if(busy.value)return
  error.value=''
  try{
    check()
    if(action!=='password'&&!confirm.value){
      confirm.value=true
      await nextTick()
      if(body.value)body.value.scrollTop=0
      return
    }
    busy.value=true
    const data=review?{id:review.id,schoolCode:review.schoolCode,decision:decision.value,note:note.value.trim()}:
      {...form,allSchools:full.value,schoolCodes:full.value?[]:form.schoolCodes,version:prev?.version||0,...(password.value?{password:password.value}:{})}
    const result=action==='password'
      ?await request<View>('password',{currentPassword:current.value,newPassword:password.value},p.v.csrf)
      :await request<View>('action',{action,data},p.v.csrf)
    emit('saved',result,review?(decision.value==='approve'?'已通过复核并签发，由商务运营下载原件。':'已驳回申请，办理意见已记录。'):
      action==='staff'?(prev?'员工权限已更新。':'员工已创建，首次登录需改密。'):'登录密码已更新。')
  }catch(e){
    if(e instanceof LoginRequired){emit('expired');return}
    confirm.value=false
    error.value=reason(e)
  }finally{busy.value=false}
}
</script>
<template>
<dialog ref="modal" aria-labelledby="personal-heading" @cancel.prevent="exit">
  <form @submit.prevent="submit">
    <header class="head">
      <h2 id="personal-heading">{{confirm?'核对后确认':heading}}</h2>
      <button v-if="!v.me.mustChange" class="icon" type="button" :disabled="busy" aria-label="关闭" @click="exit"><X/></button>
    </header>
    <div ref="body" class="fields">
      <template v-if="review">
        <div class="wide"><h3>{{school?.name}} · {{review.kind==='plan'?'基础套餐':'积分充值'}}</h3>
          <small>{{review.schoolCode}} · {{review.month}} · {{review.applicant}}（{{review.username}}）申请</small>
        </div>
        <div class="summary wide">
          <b>{{points(review.amount)}} 积分 · {{review.plan}}</b>
          <p>{{review.contract}} · {{review.priceVersion}}</p>
          <template v-if="review.kind==='credit'">
            <p>订单 {{review.orderNo}} · 实收 {{money(review.amountCents)}}</p><p>收款流水 {{review.paymentRef}}</p>
          </template>
          <template v-if="contract">
            <p>合同期 {{contract.fromMonth}} 至 {{contract.toMonth}} · {{points(contract.amount)}} 分/月</p>
            <small>{{rateSummary}}</small>
          </template>
        </div>
      </template>
      <template v-if="confirm">
        <template v-if="review">
          <h3 class="row wide"><ShieldCheck/>{{decision==='approve'?'确认通过并立即签发':'确认驳回本次申请'}}</h3>
          <p class="summary wide">{{note}}</p>
        </template>
        <template v-else>
          <h3 class="row wide"><ShieldCheck/>{{form.name}} · {{form.username}}</h3>
          <div class="summary wide">
            {{roles[form.role]}} · {{form.enabled?'启用':'停用'}}
            <p>客户范围 · {{full?'全部学校（含今后新增）':names.join('、')||'暂不分配学校'}}</p>
          </div>
          <p v-if="password" class="wide hint">已设置临时密码。请经独立渠道交付，员工登录后需更改。</p>
          <p v-if="prev" class="wide notice amber">更新后该员工需要重新登录。</p>
        </template>
      </template>
      <fieldset v-show="!confirm" class="wide" :disabled="busy||confirm">
        <template v-if="review">
          <label class="wide">办理决定<select v-model="decision" required name="decision">
            <option value="">请选择</option><option value="approve">通过并签发</option><option value="reject">驳回</option>
          </select></label>
          <label class="wide">复核意见<textarea name="note" required maxlength="200" v-model.trim="note"></textarea></label>
        </template>
        <template v-else-if="action==='staff'">
          <label>员工姓名<input name="name" v-model.trim="form.name" required maxlength="60"></label>
          <label>登录账号<input name="username" v-model.trim="form.username" required maxlength="32" :readonly="!!prev"
            autocomplete="off" pattern="[a-z][a-z0-9_.\-]{2,31}" title="小写字母开头，3 至 32 位小写英文、数字、点、横线或下划线"></label>
          <label>岗位<select name="role" v-model="form.role">
            <option v-for="(name,key) in roles" :value="key" :key="key">{{name}}</option>
          </select></label>
          <label class="row"><input name="enabled" v-model="form.enabled" type="checkbox">启用账号</label>
          <label class="wide">{{prev?'重置密码（留空保留原密码）':'初始密码'}}
            <input name="password" v-model="password" type="password" minlength="16" maxlength="128" autocomplete="new-password"
              :required="!prev" placeholder="16 至 128 个字符">
          </label>
          <div v-if="form.role==='admin'" class="wide notice">系统管理员管理全部学校的员工账号，可查看学校目录和操作记录。</div>
          <template v-else>
            <div class="head wide"><h3>客户范围</h3><label class="row">
              <input name="allSchools" v-model="form.allSchools" type="checkbox">全部学校（含今后新增）</label></div>
            <div v-if="!full" class="wide">
              <div class="row"><Search/><input class="grow" v-model="search" aria-label="查找学校" placeholder="搜索学校名称、校码">
                <small>已选 {{form.schoolCodes.length}} 所</small></div>
              <small v-if="!form.schoolCodes.length">未勾选时不开放现有客户。商务运营新增的学校会自动纳入其范围。</small>
              <div class="scope">
                <label v-for="s in list" :key="s.schoolCode" class="row">
                  <input v-model="form.schoolCodes" type="checkbox" name="schoolCodes" :value="s.schoolCode">
                  <span class="grow">{{s.name}} · {{s.schoolCode}}{{!s.enabled?'（停用）':''}}</span>
                </label>
                <p v-if="!list.length">{{v.schools.length?'暂无匹配的学校':'暂无学校。商务运营可自行新增学校。'}}</p>
              </div>
            </div>
          </template>
        </template>
        <template v-else>
          <div class="wide"><b>{{v.me.name}} · {{v.me.username}}</b><small>{{roles[v.role]}}</small></div>
          <label class="wide">当前密码<input v-model="current" type="password" name="currentPassword" required maxlength="128" autocomplete="current-password"></label>
          <label class="wide">新密码<input v-model="password" type="password" name="newPassword" required minlength="16" maxlength="128" autocomplete="new-password" placeholder="16 至 128 个字符，首尾不可留空"></label>
          <label class="wide">确认新密码<input v-model="repeat" type="password" name="confirmPassword" required minlength="16" maxlength="128" autocomplete="new-password"></label>
        </template>
      </fieldset>
    </div>
    <p v-if="error" class="notice red" role="alert"><CircleAlert/>{{error}}</p>
    <footer class="row">
      <button type="button" class="btn" :disabled="busy" @click="exit">{{v.me.mustChange?'退出登录':confirm?'返回修改':'取消'}}</button>
      <button :id="confirm?'confirm':'save'" class="btn primary" :disabled="busy">
        {{busy?'处理中…':action==='password'?'更改密码':confirm?'确认办理':'下一步核对'}}
      </button>
    </footer>
  </form>
</dialog>
</template>
<style scoped>
.scope{margin-top:12px;border:1px solid var(--line);padding:8px 13px;max-height:185px;overflow-y:auto;border-radius:9px}
.scope label{padding:7px 0;overflow-wrap:anywhere}
.row input[type=checkbox]{width:16px;flex:none}
</style>
