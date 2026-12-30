<script setup lang="ts">
import { ElPagination } from 'element-plus'
import 'element-plus/es/components/pagination/style/css'
defineProps<{total:number;size:number}>()
const page=defineModel<number>({required:true})
</script>

<template>
  <nav v-if="total>size" class="directory-pager" aria-label="人员分页">
    <span>第 {{ (page-1)*size+1 }}–{{ Math.min(page*size,total) }} 人，共 {{ total }} 人</span>
    <ElPagination v-model:current-page="page" size="small" :page-size="size" :total="total"
      :pager-count="5" layout="prev, pager, next" />
  </nav>
</template>

<style scoped>
.directory-pager{display:flex;gap:8px 16px;align-items:center;justify-content:space-between;flex-wrap:wrap;padding:12px 16px;color:var(--muted);font-size:13px}
</style>
