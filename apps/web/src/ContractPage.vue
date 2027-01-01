<script setup lang="ts">
import { computed, ref } from 'vue'
import { contractBanner } from '../../shared/approval-brief'
import AnnotatedPage from './AnnotatedPage.vue'
import type { ContractDoc } from './contract-review'

const props = defineProps<{ claimId: number; doc: ContractDoc; active: string; reviewed: boolean }>()
const emit = defineEmits<{ select: [key: string] }>()
const viewer = ref<InstanceType<typeof AnnotatedPage>>()
const items = computed(() => props.doc.analysis!.findings.flatMap(finding =>
  finding.evidence.map((e, i) => ({ finding, e, key: finding.code + '-' + i }))))
defineExpose({ locate: (page: number) => viewer.value?.locate(page) })
</script>

<template>
  <AnnotatedPage ref="viewer" :claim-id="claimId" :file-id="doc.id" :pages="doc.pages" :active="active"
     :banner="contractBanner(doc.analysis?.findings || [], reviewed)" :items="items" @select="emit('select', $event)" />
</template>
