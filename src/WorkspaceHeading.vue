<script setup lang="ts">

import { inject, useId } from 'vue'
const unread = inject('agentUnread', false)
const unreadId = useId()
const props = withDefaults(defineProps<{ value: string; agent: boolean; actions?: boolean; mobile?: boolean; searchOpen?: boolean }>(), { actions: true })
const emit = defineEmits<{ select: [value: string]; navigate: [event: MouseEvent]; search: []; new: [] }>()
function select(event: Event) {
  const control = event.target as HTMLSelectElement, value = control.value
  // Dialog cancellation must not leave the native heading on “New project…”.
  control.value = props.value
  emit('select', value)
}
</script>
<template>
  <button v-if="mobile" class="text-button navigation-button mobile-menu" aria-label="Open navigation" aria-haspopup="dialog" @click="$emit('navigate', $event)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M4 6h16M4 12h12M4 18h16" /></svg></button>
  <span class="workspace-control">
  <select class="workspace-switcher" aria-label="Workspace" :aria-describedby="unread ? unreadId : undefined" :value="value" @change="select">
    <option v-if="agent" value="agent">Agent</option>
    <option value="chat">Projects</option><option value="results">Results</option><option value="cron">Jobs</option><option value="settings">Settings</option>
  </select>
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="m5 6 3 3 3-3" /></svg>
  <span v-if="unread" class="unread-reply workspace-unread" aria-hidden="true"></span><span v-if="unread" :id="unreadId" class="sr-only">Unread Agent replies</span>
  </span>
  <button v-if="actions !== false" class="text-button heading-search" aria-label="Search projects" aria-haspopup="dialog" :aria-expanded="Boolean(searchOpen)" aria-keyshortcuts="Meta+K Control+K" @click="$emit('search')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="10" cy="10" r="6" /><path d="m15 15 5 5" /></svg></button>
  <button v-if="actions !== false" class="text-button heading-new" :aria-label="value === 'agent' ? 'New ask' : 'New project'" @click="$emit('new')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M12 5H5v15h15v-7M10 14l1-5 9-7 3 3-9 8-4 1Z" /></svg></button>
</template>
