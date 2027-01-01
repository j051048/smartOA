<script setup lang="ts">
import { computed } from 'vue'
const props=defineProps<{fields:unknown[][]}>()
import { useFieldGuide } from '@/field-guide'
const jump=useFieldGuide()
const missing=computed(()=>props.fields.filter(row=>!row[2] || !String(row[2]).trim())
  .map(([id,label])=>({id:String(id),label:String(label)})))
</script>
<template>
  <view class="field-guide">
    <text aria-live="polite">{{missing.length?'待填写 '+missing.length+' 项':'关键字段已填'}}</text>
    <button v-for="entry in missing" :key="entry.id" :aria-label="'填写'+entry.label"
      hover-class="pressed" @tap="jump(entry.id)">{{entry.label}} ↘</button>
  </view>
</template>
<style scoped>
.field-guide{display:flex;align-items:center;flex-wrap:wrap;gap:10rpx;background:#f0f8f5;color:#345950;border-radius:14rpx;padding:12rpx 16rpx;margin:14rpx 0;font-size:24rpx}
.field-guide button{color:#006253;border:1px solid #bddbd2;border-radius:12rpx;background:white;padding:12rpx 16rpx;font-size:24rpx;line-height:1.35;min-height:60rpx}
</style>