<script setup lang="ts">
import { ref, watch } from 'vue'

const props = defineProps<{ value:number }>()
const direction = ref<'up'|'down'>()
// Never count through invented financial values. Replacing the span also cancels a previous animation.
watch(() => props.value, (value, old) => { direction.value = value > old ? 'up' : 'down' })
</script>

<template>
  <b class="desk-number" :data-value="value" :data-change="direction">
    <span :key="value">{{ value }}</span>
  </b>
</template>

<style scoped>
.desk-number { display:inline-grid; position:relative; font-variant-numeric:tabular-nums; }
@media (prefers-reduced-motion:no-preference) {
  .desk-number[data-change] span { animation:desk-tick 280ms var(--ui-ease); }
  .desk-number[data-change=down] span { --from:-.32em; }
}
@keyframes desk-tick {
  from { opacity:.4; transform:translateY(var(--from,.32em)); }
  to { opacity:1; transform:translateY(0); }
}
</style>
