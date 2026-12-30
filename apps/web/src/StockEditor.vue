<script setup lang="ts">
import { computed } from 'vue'
import type { PurchaseBatch, StockBoard, StockRow } from '../../shared/purchases'
import { formatAmount } from './reimbursement'
import { quantityMilli, quantityText as qty, stockLine, stockTotal, type Form } from './purchases'

const props=defineProps<{
  f:Form; mode:'stockIn'|'issue'|'count'; batch?:PurchaseBatch; stock?:StockRow
  recipients:StockBoard['recipients']; loading:boolean
}>()
const difference=computed(()=>(props.batch?.amountCents??0)-stockTotal(props.f.lines))
const entered=computed(()=>quantityMilli(props.f.quantity))
const delta=computed(()=>entered.value===null||!props.stock?null:entered.value-props.stock.balanceMilli)
</script>

<template>
  <template v-if="mode==='stockIn' && batch">
    <div class="stock-facts">
      <strong>{{batch.batchNo}}　验收 ¥ {{formatAmount(batch.amountCents)}}</strong>
      <p>{{batch.date}} · {{batch.items}}</p>
    </div>
    <div class="stock-line" v-for="(line,i) in f.lines" :key="i">
      <div class="line-heading">
        <b>物资 {{i+1}}</b>
        <button v-if="f.lines.length>1" type="button" class="text-link red" @click="f.lines.splice(i,1)">移除</button>
      </div>
      <label>品名<input :id="'stock-name-'+i" v-model="line.name" maxlength="80" placeholder="按验收单填写"/></label>
      <label>规格（选填）<input :id="'stock-spec-'+i" v-model="line.spec" maxlength="80" placeholder="型号、包装等"/></label>
      <div class="three">
        <label>入库数量<input :id="'stock-quantity-'+i" v-model="line.quantity" inputmode="decimal" placeholder="最多 3 位小数"/></label>
        <label>计量单位<input :id="'stock-unit-'+i" v-model="line.unit" maxlength="16" placeholder="件、箱、千克等"/></label>
        <label>本行金额（元）<input :id="'stock-amount-'+i" v-model="line.amount" inputmode="decimal" placeholder="含税金额"/></label>
      </div>
    </div>
    <div class="line-heading">
      <button id="stock-add" type="button" class="text-link" :disabled="f.lines.length>=30" @click="f.lines.push(stockLine(Math.max(0,difference)))">
        ＋ 添加物资（{{f.lines.length}} / 30）
      </button>
      <strong v-if="difference" class="warn">{{difference>0?'尚差':'超出'}} ¥ {{formatAmount(Math.abs(difference))}}</strong>
      <strong v-else>合计 ¥ {{formatAmount(batch.amountCents)}} · 金额相符</strong>
    </div>
  </template>
  <template v-else-if="stock">
    <div class="stock-facts">
      <strong>{{stock.name}}　{{stock.spec}}</strong>
      <p>{{stock.batchNo}} · {{stock.hall||stock.unitName}}　账面库存 {{qty(stock.balanceMilli)}} {{stock.unit}}</p>
    </div>
    <label v-if="mode==='issue'">领用人
      <select id="stock-recipient" v-model="f.recipientId" :disabled="loading">
        <option disabled :value="0">{{loading?'正在读取人员…':recipients.length?'请选择领用人':'未找到可选人员'}}</option>
        <option v-for="p in recipients" :key="p.id" :value="p.id">{{p.name}} · {{p.unitName}}</option>
      </select>
    </label>
    <label>{{mode==='issue'?'本次领用数量':'实盘数量'}}（{{stock.unit}}）
      <input id="stock-quantity" v-model="f.quantity" inputmode="decimal" placeholder="最多 3 位小数"/>
    </label>
    <p v-if="mode==='count' && delta!==null" class="stock-facts">{{delta===0?'账实相符':(delta>0?'盘盈 ':'盘亏 ')+qty(Math.abs(delta))+' '+stock.unit}}</p>
    <p v-else-if="mode==='issue' && entered && entered<=stock.balanceMilli" class="stock-facts">领用后结存 {{qty(stock.balanceMilli-entered)}} {{stock.unit}}</p>
  </template>
</template>

<style scoped src="./meal-editor.css"></style>
<style scoped>
.stock-line { display:grid; gap:14px; padding:16px; border:1px solid var(--line); border-radius:12px; grid-template-columns:repeat(2,minmax(0,1fr)); }
.three,.line-heading { grid-column:1/-1; }
.three { display:grid; gap:12px; grid-template-columns:repeat(3,minmax(0,1fr)); }
.line-heading { display:flex; align-items:center; flex-wrap:wrap; justify-content:space-between; gap:10px; }
.stock-facts { background:#eff8f5; color:var(--teal); border-radius:10px; padding:14px; line-height:1.75; white-space:pre-wrap; }
.warn { color:#995625; }
@media(max-width:520px){ .stock-line,.three { grid-template-columns:minmax(0,1fr); } }
</style>
