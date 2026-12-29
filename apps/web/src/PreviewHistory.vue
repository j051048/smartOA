<script setup lang="ts">
import type { Edit } from './finance-review'
import { localTime } from './office'
import { fields, formatValue, type Field } from './voucher'

defineProps<{ history: Edit[] }>()
</script>

<template>
  <div class="preview-history">
    <section v-for="edit in history" :key="edit.version">
      <small>第 {{ edit.version }} 次 · {{ edit.actor }} · {{ localTime(edit.createdAt) }}</small>
      <p>{{ edit.reason }}</p>
      <p v-for="(change, i) in edit.changes" :key="i">
        <template v-if="change.lineIndex !== null">第 {{ change.lineIndex + 1 }} 项 · </template>
        {{ fields[change.field as Field] }}　{{ formatValue(change.field, change.before) }} → <b>{{ formatValue(change.field, change.after) }}</b>
      </p>
    </section>
  </div>
</template>

<style scoped>
.preview-history { margin: 6px 0; max-height: 200px; overflow: auto; }
section { border-left: 2px solid #72aea7; padding: 3px 10px; margin: 8px 0; }
small { color: var(--muted); font-size: 12px; }
p { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 13px; margin: 3px 0; }
</style>
