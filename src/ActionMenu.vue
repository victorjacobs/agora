<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
const props = defineProps<{ label: string; items: { label: string; disabled?: boolean; action: () => void }[] }>()
const id = useId()
const trigger = ref<HTMLButtonElement>()
const menu = ref<HTMLElement>()
const open = ref(false)
const position = ref({ left: '0px', top: '0px', maxHeight: '100vh' })
function close(restore = false) { open.value = false; if (restore) trigger.value?.focus() }
function place() {
  const anchor = trigger.value?.getBoundingClientRect(), panel = menu.value
  if (!anchor || !panel) return
  const viewport = window.visualViewport
  const left = viewport?.offsetLeft || 0, top = viewport?.offsetTop || 0
  const width = viewport?.width || window.innerWidth, height = viewport?.height || window.innerHeight
  position.value = { left: `${Math.max(left + 8, Math.min(anchor.right - panel.offsetWidth, left + width - panel.offsetWidth - 8))}px`, top: `${Math.max(top + 8, Math.min(anchor.bottom + 4, top + height - panel.offsetHeight - 8))}px`, maxHeight: `${Math.max(0, height - 16)}px` }
}
function buttons() { return [...(menu.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || [])] }
async function show(last = false) {
  open.value = true
  await nextTick(); place()
  const options = buttons(); (last ? options.at(-1) : options[0])?.focus()
}
function keydown(event: KeyboardEvent) {
  const options = buttons(), index = options.indexOf(document.activeElement as HTMLButtonElement)
  if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault()
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length
    options[next]?.focus()
  }
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true) }
  // Return to the trigger before the browser performs normal Tab navigation.
  if (event.key === 'Tab') close(true)
}
function outside(event: PointerEvent) { if (!menu.value?.contains(event.target as Node) && !trigger.value?.contains(event.target as Node)) close() }
function focusOutside(event: FocusEvent) { if (!menu.value?.contains(event.target as Node) && !trigger.value?.contains(event.target as Node)) close() }
function cleanup() {
  document.removeEventListener('pointerdown', outside); document.removeEventListener('focusin', focusOutside)
  window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true)
  window.visualViewport?.removeEventListener('resize', place); window.visualViewport?.removeEventListener('scroll', place)
}
watch(open, value => {
  cleanup()
  if (!value) return
  document.addEventListener('pointerdown', outside); document.addEventListener('focusin', focusOutside)
  window.addEventListener('resize', place); window.addEventListener('scroll', place, true)
  window.visualViewport?.addEventListener('resize', place); window.visualViewport?.addEventListener('scroll', place)
})
onBeforeUnmount(cleanup)
</script>
<template>
  <button ref="trigger" type="button" class="text-button action-menu-trigger" :aria-label="label" aria-haspopup="menu" :aria-expanded="open" :aria-controls="open ? id : undefined" @click="open ? close(true) : show()" @keydown.down.prevent="show()" @keydown.up.prevent="show(true)">…</button>
  <Teleport to="body">
    <div v-if="open" :id="id" ref="menu" class="action-menu" role="menu" :aria-label="label" :style="position" @keydown="keydown">
      <button v-for="(item, index) in props.items" :key="index" type="button" role="menuitem" tabindex="-1" :disabled="item.disabled" @click="close(true); item.action()">{{ item.label }}</button>
    </div>
  </Teleport>
</template>
