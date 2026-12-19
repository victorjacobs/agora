<script setup lang="ts">
defineProps<{ model?: string; provider?: string }>()
</script>

<template>
  <div class="thread-model-slot"><span v-if="model" class="thread-model" :title="provider ? `${model} · ${provider}` : model" :aria-label="`Model in this thread: ${model}`">{{ model }}</span></div>
</template>

<style scoped>
.thread-model-slot { min-height: 1.3em; margin-top: 2px; font-size: 11px; line-height: 1.3; }
.thread-model { display: block; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); }
</style>
