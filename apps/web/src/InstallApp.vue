<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { Download } from '@lucide/vue'
import type { InstallPromptEvent } from './pwa'

const prompt = ref<InstallPromptEvent>()

function onPrompt(event: Event) {
  event.preventDefault()
  prompt.value = event as InstallPromptEvent
}

function onInstalled() {
  prompt.value = undefined
}

async function install() {
  const event = prompt.value
  if (!event) return
  prompt.value = undefined
  try {
    await event.prompt()
    await event.userChoice
  } catch {
    // 浏览器拒绝本次安装提示时保持页面原状，用户仍可从地址栏或浏览器菜单安装。
  }
}

onMounted(() => {
  window.addEventListener('beforeinstallprompt', onPrompt)
  window.addEventListener('appinstalled', onInstalled)
})
onUnmounted(() => {
  window.removeEventListener('beforeinstallprompt', onPrompt)
  window.removeEventListener('appinstalled', onInstalled)
})
</script>

<template>
  <button v-if="prompt" id="install-app" class="install-app" type="button" @click="install">
    <Download :size="16" />安装到桌面
  </button>
</template>
