<script setup lang="ts">
import { computed,ref,watch } from 'vue'
import { ArrowLeft,ArrowRight,ChevronLeft,ChevronRight,ClipboardList,Clock3,Moon,PenLine,Soup,Sun,Sunrise,UserRound } from '@lucide/vue'
import { mealNames,mealPeriods,mealPostNames,type MealBoard,type MealShift } from '../../shared/meals'
import type { FoodHall } from '../../shared/food'
import xiaohe from '../../miniapp/src/static/desk-he.png'
import { calendarRange,shiftMonth,weekday,weekdays,validDate } from './schedule'
import { caseLabel,orderMeals } from './meal-ui'
import { mealLabel } from './meal-ledger'

const props=defineProps<{board:MealBoard;halls:FoodHall[];enabled:boolean}>()
const emit=defineEmits<{ view:[id:number,write:boolean]; notices:[]; food:[id:number] }>()
const anchor=ref(props.board.today)
const filter=ref(''),date=ref(''),page=ref(1)
const mine=computed(()=>orderMeals(props.board.shifts.filter(s=>s.mine),props.board.today))
const main=computed(()=>mine.value.find(s=>s.date>=props.board.today && s.state!=='cancelled'))
const period=computed(()=>mine.value.filter(s=>s.date.startsWith(anchor.value.slice(0,7))))
const planned=computed(()=>period.value.filter(s=>s.state!=='cancelled'))
const submitted=(s:MealShift)=>s.state==='submitted'||s.state==='abnormal'
const matches=computed(()=>period.value.filter(s=>(!date.value||date.value===s.date)&&(!filter.value||
  (filter.value==='done'?submitted(s):filter.value==='today'?s.canSubmit:filter.value==='future'?s.date>props.board.today && s.state==='scheduled':s.state===filter.value))))
const pages=computed(()=>Math.max(1,Math.ceil(matches.value.length/8)))
watch([anchor,filter,date],()=>page.value=1)
watch(pages,n=>page.value=Math.min(n,page.value))
const icons={breakfast:Sunrise,lunch:Sun,dinner:Moon}
const dateName=(d:string)=>Number(d.slice(5,7))+'月'+Number(d.slice(8))+'日'
const cal=computed(()=>calendarRange(anchor.value,'month').dates.map(d=>{
  const entries=planned.value.filter(s=>s.date===d)
  const label=entries.map(s=>mealNames[s.meal]+' '+mealLabel(s,props.board.today)).join('、')
  const tone=entries.some(s=>s.state==='missed'||s.conflict||s.canSubmit)?'late':entries.some(s=>!submitted(s))?'soon':'done'
  return {d,entries,label,tone}
}))
function month(offset:number){
  const next=offset?shiftMonth(anchor.value,offset):props.board.today
  if(validDate(next)) anchor.value=next
  date.value=filter.value=''
}
function select(d:string,entries:MealShift[]){
  if(entries.length===1)emit('view',entries[0].id,entries[0].canSubmit)
  else { date.value=date.value===d?'':d; filter.value='' }
}
const notices=computed(()=>props.halls.filter(h=>h.bulletin).slice(0,3))
</script>

<template>
  <div class="columns">
    <div>
      <section id="meal-today" class="hero">
        <div class="art"><img :src="xiaohe" alt="众小合"/><span>{{main?.submittedAt?'记录已收到':'众小合提醒您'}}</span></div>
        <div class="line kicker"><Sun :size="17"/>{{main && main.date>board.today?'下次陪餐':'今日陪餐'}}
          <span v-if="main" class="tag" :class="{amber:main.canSubmit,rejected:main.overdue||main.conflict}">{{mealLabel(main,board.today)}}</span>
        </div>
        <template v-if="main">
          <h2>{{main.hall}} · {{mealNames[main.meal]}}</h2>
          <div class="line meta"><Clock3 :size="16"/>{{main.date!==board.today?dateName(main.date):''}} {{mealPeriods[main.meal]}}
            <UserRound :size="16"/>{{main.person}} · {{mealPostNames[main.post]}}</div>
          <div class="line action">
            <button :id="main.canSubmit?'meal-write':'meal-view'" @click="emit('view',main.id,main.canSubmit)">
              <component :is="main.canSubmit?PenLine:ClipboardList" :size="17"/>{{main.canSubmit?'填写陪餐记录':submitted(main)?'查看陪餐记录':'查看安排'}}
            </button>
            <button v-if="main.caseId" class="text-link" @click="emit('food',main.caseId)">跟踪问题 <ArrowRight :size="15"/></button>
            <span v-else-if="main.conflict">请联系排班员换班</span>
            <span v-else-if="main.canSubmit">请在陪餐后当天提交</span>
          </div>
        </template>
        <template v-else>
          <h2>今天没有陪餐安排</h2>
          <p>{{enabled?'新增班次会显示在这里，也可在下方查阅历史记录。':'当前已暂停新增排班，可继续查阅历史记录。'}}</p>
        </template>
      </section>
      <section class="panel data-panel">
        <div class="panel-title"><h2>我的陪餐安排</h2>
          <div class="filters">
            <button v-if="date" class="text-link" @click="date=''">{{dateName(date)}} ×</button>
            <span v-else>{{anchor.slice(0,7)}}</span>
            <select aria-label="筛选陪餐状态" v-model="filter">
              <option value="">全部状态</option><option value="today">今日待填</option><option value="future">待陪餐</option>
              <option value="done">已提交</option><option value="abnormal">已报异常</option>
              <option value="missed">未填报</option><option value="cancelled">已取消</option>
            </select>
          </div>
        </div>
        <div class="grid-scroll">
          <table class="office-table">
            <thead><tr><th>日期</th><th>餐次</th><th>陪餐地点</th><th>状态</th><th>操作</th></tr></thead>
            <tbody>
              <tr v-for="s in matches.slice(8*(page-1),8*page)" :key="s.id" :id="'meal-row-'+s.id">
                <td>{{dateName(s.date)}} <small>{{s.date===board.today?'今天':'周'+weekdays[weekday(s.date)]}}</small></td>
                <td><span class="line"><component :is="icons[s.meal]" :size="16" :class="s.meal"/>{{mealNames[s.meal]}}</span></td>
                <td>{{s.hall}}</td>
                <td><span class="tag" :class="{amber:s.canSubmit,rejected:s.conflict||s.overdue||s.state==='abnormal',neutral:s.state==='cancelled'}">
                    {{mealLabel(s,board.today)}}</span><small v-if="s.caseId">{{caseLabel(s)}}</small></td>
                <td><button class="text-link" @click="emit('view',s.id,s.canSubmit)">{{s.canSubmit?'去填报':submitted(s)?'查看记录':'查看安排'}}</button></td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="!matches.length" class="empty">{{period.length?'没有匹配的班次':'本月暂无陪餐安排'}}</div>
        <div class="table-footer"><span>本月共 {{planned.length}} 班 · 已交 {{planned.filter(submitted).length}} 班</span>
          <div v-if="pages>1" class="row-actions"><button class="icon-link" :disabled="page===1" aria-label="上一页" @click="page--"><ArrowLeft/></button>
            {{page}} / {{pages}}<button class="icon-link" :disabled="page===pages" aria-label="下一页" @click="page++"><ArrowRight/></button></div>
        </div>
      </section>
    </div>
    <aside>
      <section class="panel calendar">
        <div class="between"><h2>陪餐日历</h2>
          <div class="line"><button aria-label="上月" @click="month(-1)"><ChevronLeft :size="16"/></button>
            <button title="回到本月" @click="month(0)">{{anchor.slice(0,4)}}年{{Number(anchor.slice(5,7))}}月</button>
            <button aria-label="下月" @click="month(1)"><ChevronRight :size="16"/></button></div>
        </div>
        <div class="cal">
          <span v-for="w in weekdays" :key="w">{{w}}</span>
          <button v-for="c in cal" :key="c.d" :disabled="!c.entries.length" :aria-label="c.d+' '+c.label" :title="c.label"
            :class="[c.entries.length?c.tone:'',{today:c.d===board.today,chosen:c.d===date,grey:!c.d.startsWith(anchor.slice(0,7))}]"
            @click="select(c.d,c.entries)">{{Number(c.d.slice(8))}}</button>
        </div>
        <div class="legend line"><span class="late">待交 / 未交</span><span class="done">已交</span><span class="soon">待陪餐</span></div>
      </section>
      <section class="panel notices">
        <div class="between"><h2>今日公示</h2><button class="text-link" @click="emit('notices')">查看全部 <ChevronRight :size="15"/></button></div>
        <button v-for="h in notices" :key="h.id" class="notice" @click="emit('notices')"><Soup :size="20"/>
          <span><b>{{h.name}}</b><small>{{h.bulletin}}</small></span><ChevronRight :size="16"/></button>
        <p v-if="!notices.length">今日暂无公示</p>
      </section>
    </aside>
  </div>
</template>
<style scoped>
.line,.between,.action button,.notice {display:flex;align-items:center;gap:8px}
.between {justify-content:space-between;flex-wrap:wrap}
.hero {color:#165856;min-height:222px;padding:26px 29px;background:linear-gradient(105deg,#e2f7ef,#d6efe9);border:1px solid #cdebe0}
.hero::before {opacity:.82;background-size:auto 87%;background-position:125% bottom;mask-image:linear-gradient(to left,black,transparent 62%)}
.art{position:absolute;inset:0;z-index:-1;pointer-events:none}
.art img{position:absolute;right:4%;bottom:9%;width:min(25%,176px);filter:drop-shadow(0 7px 8px #2c80652e)}
.art span{position:absolute;right:calc(5% + min(21%,153px));top:13%;font-size:12px;background:#fffffff5;padding:6px 12px;border-radius:12px 12px 2px}
.kicker{font-weight:600}
.hero h2{font-size:clamp(22px,2vw,30px);color:#0e423a;margin:14px 0 9px}
.hero h2,.meta,.action {max-width:71%;flex-wrap:wrap;overflow-wrap:anywhere}
.meta svg+svg{margin-left:6px}
.action {margin-top:23px;font-size:12px;gap:16px}
.action button:first-child{color:white;background:var(--teal);box-shadow:0 4px 8px #00857117;padding:12px 19px;font-size:15px;border-radius:10px;font-weight:600}
.action button:first-child:hover{background:#00594e}
.filters{padding:9px 0;color:var(--muted)}
.filters select{height:32px}
.office-table td:first-child{min-width:0}
.office-table td,.office-table th{padding-block:12px}
.office-table td:nth-child(3){white-space:normal;overflow-wrap:anywhere}
.office-table td:last-child button{margin-left:auto}
.office-table th:last-child{text-align:right}
.office-table small,.notices p {color:var(--muted)}
.text-link{color:var(--teal);font-weight:600}
.lunch{color:#dd870c}.breakfast{color:#2678c1}.dinner{color:#8962d1}
.neutral{color:var(--muted);background:#edf1f2}
.calendar,.notices{padding:20px 22px}
.cal{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));text-align:center;row-gap:6px;margin:20px 0}
.cal span{color:var(--muted);font-size:12px}
.cal button{width:34px;height:34px;max-width:100%;border-radius:10px;position:relative;justify-self:center}
.cal button:not(:disabled):hover,.cal .chosen{background:#def3ed;color:#026554}
.cal .grey{color:#a6b2b3}
.late{--dot:#e67534}.soon{--dot:#668ddd}.done{--dot:#12a577}
.cal .today{color:white;background:#00796b;font-weight:600;--dot:white}
.legend{justify-content:center;gap:16px;font-size:12px;color:var(--muted);border-top:1px solid var(--line);padding-top:16px}
.cal button:not(:disabled)::after,.legend span::before{content:'';width:5px;height:5px;border-radius:50%;background:var(--dot);display:inline-block;margin-right:5px}
.cal button:not(:disabled)::after{position:absolute;left:calc(50% - 2px);bottom:3px}
.notices{margin-top:18px}
.notice{width:100%;padding:14px 0;text-align:left;gap:13px;color:var(--teal)}
.notice+.notice{border-top:1px solid var(--line)}
.notice span{flex:1;min-width:0;color:#19363a}
.notice small{display:block;margin-top:5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted)}
@media(max-width:1170px){.columns{grid-template-columns:minmax(0,1fr)}aside{display:grid;grid-template-columns:1fr 1fr;gap:16px;align-items:start}.notices{margin:0}}
@media(max-width:710px){aside{grid-template-columns:minmax(0,1fr)}.hero{padding:18px 15px;min-height:185px}.hero h2{font-size:21px}
  .art img{width:27%;right:1.5%}.art span{top:10%;right:4%;font-size:10px;padding:5px 7px}.meta{font-size:12px;gap:4px}
  .action{gap:6px;margin-top:15px}.action span{display:none}.action button:first-child{padding:10px 14px;font-size:13px}
  .office-table th,.office-table td,.office-table :is(th,td):first-child,.office-table :is(th,td):last-child{padding:9px 4px;font-size:12px}
  .office-table small{display:block}.office-table td:first-child{min-width:55px;padding-left:9px}.office-table td:last-child{padding-right:9px}
  .office-table .line svg{display:none}.office-table .tag{font-size:11px;padding:3px 5px}}
</style>
