<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import ProviderQuota from './ProviderQuota.vue'
import type { ModelProvider } from './hermes/settings'
import type { ProviderQuota as Quota } from './hermes/quota'

const props = defineProps<{ providers: ModelProvider[]; currentProvider: string; profile?: string; connected: boolean; identity: string; scope: string; signOutError: string; signingOut: boolean; load: (provider: string, profile?: string) => Promise<Quota> }>()
const emit = defineEmits<{ signout: [] }>()
const id = useId()
const trigger = ref<HTMLButtonElement>()
const panel = ref<HTMLElement>()
const opened = ref(false)
const position = ref({ left: '0px', top: '0px', maxHeight: '100vh' })
let observer: ResizeObserver | undefined
function close(restore = false) { opened.value = false; if (restore) trigger.value?.focus() }
function place() {
  const anchor = trigger.value?.getBoundingClientRect(), element = panel.value
  if (!anchor || !element) return
  const viewport = window.visualViewport
  const left = viewport?.offsetLeft || 0, top = viewport?.offsetTop || 0
  const width = viewport?.width || window.innerWidth, height = viewport?.height || window.innerHeight
  position.value = { left: `${Math.max(left + 8, Math.min(anchor.right - element.offsetWidth, left + width - element.offsetWidth - 8))}px`, top: `${Math.max(top + 8, Math.min(anchor.bottom + 6, top + height - element.offsetHeight - 8))}px`, maxHeight: `${Math.max(0, height - 16)}px` }
}
async function show() {
  opened.value = true
  await nextTick()
  if (!opened.value) return
  place()
  panel.value?.querySelector<HTMLButtonElement>('[aria-label="Close usage"]')?.focus()
  if (typeof ResizeObserver !== 'undefined') { observer = new ResizeObserver(place); if (panel.value) observer.observe(panel.value) }
}
function outside(event: Event) { if (!panel.value?.contains(event.target as Node) && !trigger.value?.contains(event.target as Node)) close() }
function cleanup() {
  observer?.disconnect(); observer = undefined
  document.removeEventListener('pointerdown', outside); document.removeEventListener('focusin', outside)
  window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true)
  window.visualViewport?.removeEventListener('resize', place); window.visualViewport?.removeEventListener('scroll', place)
}
watch(opened, value => {
  cleanup()
  if (!value) return
  document.addEventListener('pointerdown', outside); document.addEventListener('focusin', outside)
  window.addEventListener('resize', place); window.addEventListener('scroll', place, true)
  window.visualViewport?.addEventListener('resize', place); window.visualViewport?.addEventListener('scroll', place)
})
watch(() => props.scope, () => close())
onBeforeUnmount(cleanup)
</script>

<template>
  <button ref="trigger" type="button" class="text-button usage-trigger" aria-label="Usage" title="Usage" aria-haspopup="dialog" :aria-expanded="opened" :aria-controls="opened ? id : undefined" @click="opened ? close(true) : show()">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 17a9 9 0 1 1 16 0M5 17h14M12 12l5-5"/><circle cx="12" cy="12" r="1.5"/></svg>
  </button>
  <Teleport to="body">
    <section v-if="opened" :id="id" ref="panel" class="usage-popover" role="dialog" aria-label="Usage details" :style="position" @keydown.esc.prevent.stop="close(true)">
      <header><h2>Usage</h2><button type="button" class="text-button" aria-label="Close usage" @click="close(true)">×</button></header>
      <ProviderQuota embedded :providers="providers" :current-provider="currentProvider" :profile="profile" :connected="connected" :load="load" />
      <footer v-if="identity"><span class="usage-identity">{{ identity }}</span><button type="button" class="text-button usage-signout" :disabled="signingOut" @click="emit('signout')">{{ signingOut ? 'Signing out…' : 'Sign out' }}</button></footer>
      <p v-if="signOutError" role="alert" class="usage-error">{{ signOutError }}</p>
    </section>
  </Teleport>
</template>

<style scoped>
.usage-trigger { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; width: 36px; height: 36px; padding: 8px; color: var(--muted); }
.usage-trigger svg { width: 19px; height: 19px; }
.usage-popover { position: fixed; z-index: 120; width: min(320px, calc(100vw - 16px)); box-sizing: border-box; overflow-y: auto; overscroll-behavior: contain; padding: 14px; border: 1px solid var(--border); border-radius: 12px; background: var(--surface); color: var(--text); box-shadow: 0 12px 40px #0002; }
.usage-popover > header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
h2 { margin: 0; font-size: 15px; font-weight: 600; }
.usage-popover > header button { width: 32px; height: 32px; padding: 0; font-size: 20px; }
footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--border); }
.usage-identity { min-width: 0; overflow-wrap: anywhere; color: var(--muted); font-size: 12px; }
.usage-signout { flex-shrink: 0; font-size: 12px; color: var(--error); }
.usage-error { font-size: 12px; color: var(--error); }
@media (max-width: 760px) { .usage-trigger { width: 44px; height: 44px; } .usage-popover > header button, .usage-signout { min-width: 44px; min-height: 44px; } }
</style>
