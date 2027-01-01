<template>
  <!-- The surrounding section announces loading once. These rows are decorative. -->
  <div class="desk-loading" aria-hidden="true">
    <div v-for="i in 3" :key="i"><span></span></div>
  </div>
</template>

<style scoped>
.desk-loading { padding-block:4px; }
.desk-loading div { display:flex; align-items:center; gap:12px; min-height:76px; }
.desk-loading div + div { border-top:1px solid var(--line); }
.desk-loading div::before, .desk-loading span, .desk-loading span::after {
  content:""; display:block; border-radius:6px; background:var(--line);
}
.desk-loading div::before { width:36px; height:36px; border-radius:11px; }
.desk-loading span { width:40%; height:12px; margin-bottom:20px; }
.desk-loading div:nth-child(2) span { width:31%; }
.desk-loading span::after { width:135%; height:10px; transform:translateY(22px); opacity:.65; }
</style>
