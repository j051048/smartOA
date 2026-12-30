<script setup lang="ts">
import { ref, shallowRef } from 'vue'
import { onShow, onHide, onPullDownRefresh } from '@dcloudio/uni-app'
import { getPurchaseStock, errorText, requireUser } from '@/api'
import { refreshBadge } from '@/deskBadge'
import StockLedger from '@/components/StockLedger.vue'
import StockForm from '@/components/StockForm.vue'
import type { StockBoard, StockRow } from '../../../../shared/purchases'

const board=shallowRef<StockBoard>()
const form=shallowRef<{action:'issue'|'count';stock:StockRow}>()
const error=ref('')
let generation=0
async function refresh() {
  if(!requireUser() || form.value) return
  const seq=++generation
  error.value=''
  try {
    const next=await getPurchaseStock()
    if(seq===generation) board.value=next
  } catch(e) {
    if(seq===generation) { board.value=undefined; error.value=errorText(e) }
  }
}
function start(action:'issue'|'count',stock:StockRow) {
  if(!stock.canManage || form.value) return
  generation++
  form.value={action,stock}
  uni.pageScrollTo({scrollTop:0,duration:0})
}
function finish(saved:boolean) {
  form.value=undefined
  if(saved) {
    uni.showToast({title:'库存已更新',icon:'success'})
    void refreshBadge()
  }
  void refresh()
}
onShow(refresh)
onHide(()=>{ generation++ })
onPullDownRefresh(()=>{ void refresh().finally(()=>uni.stopPullDownRefresh()) })
</script>
<template>
  <view class="sheet">
    <view v-if="error" class="card error">{{error}} <button class="link" @tap="refresh">重新读取</button></view>
    <view v-else-if="!board" class="empty hint">正在读取库存…</view>
    <template v-else>
      <StockForm v-if="form" :action="form.action" :stock="form.stock" :recipients="board.recipients" @done="finish(true)" @back="finish(false)" />
      <StockLedger v-show="!form" standalone :stocks="board.stocks" :movements="board.movements" @act="start" />
    </template>
  </view>
</template>
