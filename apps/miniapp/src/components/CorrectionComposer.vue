<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Claim } from '@/office'
import type { ContractReport } from '@/contracts'
import type { Finance } from '@/finance-audit'
import { positions, type Position } from '@/correction-items'

type Row = { text:string; file:number; position?:Position }
const props=defineProps<{claim:Claim; finance?:Finance; contracts?:ContractReport; items:Row[]; length:number; disabled:boolean}>()
const emit=defineEmits<{ change:[Row[]]; editing:[boolean] }>()
const editIndex=ref(-1)
const active=ref(false)
const selected=ref(0)
const point=ref<Position>()
const content=ref('')
const message=ref('')
const options=computed(()=>positions(props.claim.attachments[selected.value-1]?.id,props.finance,props.contracts))

function open(index=-1) {
  if(props.disabled) return
  editIndex.value=index
  const prior=props.items[index]
  selected.value=prior?.file || 0
  point.value=prior?.position
  content.value=prior?.text || ''
  message.value=''
  active.value=true
  emit('editing',true)
}
function close() {
  active.value=false
  emit('editing',false)
}
function remove(index:number) {
  if(!props.disabled) emit('change',props.items.filter((_,i)=>i!==index))
}
function matches(pos:Position) { return point.value?.page===pos.page && point.value.line===pos.line }
function save() {
  if(props.disabled) return
  const text=content.value.trim()
  if(!text) { message.value='请写明经办人需要补充或核对的内容。';return }
  if(point.value && !options.value.some(matches)) { message.value='原文位置已变化，请重新选择。';return }
  const next=[...props.items]
  const row={text,file:selected.value,position:point.value}
  if(editIndex.value<0) next.push(row)
  else next[editIndex.value]=row
  emit('change',next)
  close()
}
</script>
<template>
  <view id="return-items">
    <view v-for="(entry,index) in items" :key="index" class="requirement">
      <view class="between">
        <text>补正 {{ index+1 }}</text>
        <view v-if="!active" class="row">
          <button class="link" :disabled="disabled" @tap="open(index)">修改</button>
          <button class="remove" :disabled="disabled" @tap="remove(index)">移除</button>
        </view>
      </view>
      <view v-if="entry.file" class="hint wrap">材料{{ entry.file }} · {{ claim.attachments[entry.file-1]?.name }}
        <text v-if="entry.position"> · 第{{ entry.position.page }}页第{{ entry.position.line }}行</text>
      </view>
      <view class="wrap">{{ entry.text }}</view>
    </view>
    <button v-if="!active" id="return-item-add" class="add link" :disabled="disabled" @tap="open()">＋ 添加补正要求</button>
    <view v-else class="editor">
      <view class="between"><text>选择要补正的材料</text><button class="link" @tap="close">取消</button></view>
      <button class="option" :class="{chosen:!selected}" @tap="selected=0; point=undefined">整单说明或缺少材料</button>
      <button v-for="(f,i) in claim.attachments" :key="f.id" :id="'return-file-'+(i+1)" class="option wrap" :class="{chosen:selected===i+1}"
        @tap="selected=i+1; point=undefined">{{ i+1 }} · {{ f.name }}</button>
      <view v-if="selected && options.length">
        <view class="hint">定位原文（可选）</view>
        <scroll-view class="points" scroll-y>
          <button class="option" :class="{chosen:!point}" @tap="point=undefined">整份原件</button>
          <button v-for="(pos,i) in options" :key="i" :id="'return-point-'+i" class="option wrap"
            :class="{chosen:matches(pos)}" @tap="point=pos">第{{ pos.page }}页 · 第{{ pos.line }}行 · {{ pos.label }}</button>
        </scroll-view>
      </view>
      <view v-else-if="selected" class="hint">暂无可定位行，退回时将关联整份原件。</view>
      <textarea v-model="content" id="return-item-text" maxlength="300" placeholder="例如：请核对签收单第二项金额" />
      <view v-if="message" class="error">{{ message }}</view>
      <button id="return-item-save" class="save" :disabled="disabled" @tap="save">确定这项要求</button>
    </view>
    <view v-if="active || items.length" class="hint" :class="{error:length>500}">
      补正要求与意见共 {{ length }}/500 字。移除全部要求后可同意审批。
    </view>
  </view>
</template>
<style scoped>
.requirement,.editor{padding:22rpx;margin:18rpx 0;background:#fff7ea;border-radius:18rpx;line-height:1.7}
.add,.remove{padding:18rpx 0;text-align:left}
.remove{color:#9b4928;margin-left:24rpx}
.option,.save{background:white;border:1px solid #d3e2e7;border-radius:14rpx;padding:16rpx;margin:12rpx 0;text-align:left}
.chosen{color:#075c56;border-color:#078778;background:#e5f5ee;font-weight:600}
.points{height:236rpx}
.save{background:var(--brand);color:white;text-align:center}
textarea{padding:18rpx;background:white;border-radius:12rpx;width:100%;box-sizing:border-box;height:142rpx;margin-top:16rpx}
</style>
