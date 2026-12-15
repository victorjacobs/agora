<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch, type CSSProperties } from 'vue'
import type { CommandChoice } from './hermes/commands'

const props = withDefaults(defineProps<{ draft: string; scope: string; connected: boolean; idPrefix?: string; load: () => Promise<CommandChoice[]> }>(), { idPrefix: 'slash' })
const listId = computed(() => `${props.idPrefix}-options`)
const optionId = (index: number) => `${props.idPrefix}-option-${index}`
const emit = defineEmits<{ select: [command: string] }>()
const choices = ref<CommandChoice[]>([])
const loading = ref(false)
const error = ref('')
const selected = ref(0)
const dismissed = ref(false)
const query = computed(() => /^\/[^\s/]*$/.test(props.draft) ? props.draft.toLowerCase() : undefined)
const visible = computed(() => query.value !== undefined && !dismissed.value)
const matches = computed(() => choices.value.filter(choice => choice.name.toLowerCase().startsWith(query.value || '/')).slice(0, 50))
const picker = ref<HTMLElement>()
const placement = ref<CSSProperties>({ position: 'fixed' })
watch(picker, (element, _previous, onCleanup) => {
  const anchor = element?.parentElement
  if (!anchor) return
  const viewport = window.visualViewport
  const position = () => {
    const rect = anchor.getBoundingClientRect()
    const left = (viewport?.offsetLeft || 0) + 8
    const top = (viewport?.offsetTop || 0) + 8
    const right = left + (viewport?.width || window.innerWidth) - 16
    const bottom = top + (viewport?.height || window.innerHeight) - 16
    const above = Math.max(top, Math.min(rect.top - 8, bottom))
    const below = Math.max(top, Math.min(rect.bottom + 8, bottom))
    const openBelow = above - top < 100 && bottom - below > above - top
    const width = Math.min(rect.width, Math.max(0, right - left))
    placement.value = {
      position: 'fixed',
      left: `${Math.max(left, Math.min(rect.left, right - width))}px`,
      width: `${width}px`,
      ...(openBelow ? { top: `${below}px` } : { bottom: `${window.innerHeight - above}px` }),
      maxHeight: `${Math.min(294, openBelow ? bottom - below : above - top)}px`,
    }
  }
  position()
  window.addEventListener('resize', position)
  window.addEventListener('scroll', position, true)
  viewport?.addEventListener('resize', position)
  viewport?.addEventListener('scroll', position)
  const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(position)
  observer?.observe(anchor)
  if (anchor.parentElement) observer?.observe(anchor.parentElement)
  onCleanup(() => {
    observer?.disconnect()
    window.removeEventListener('resize', position)
    window.removeEventListener('scroll', position, true)
    viewport?.removeEventListener('resize', position)
    viewport?.removeEventListener('scroll', position)
  })
}, { flush: 'post' })
let generation = 0
onBeforeUnmount(() => { generation++ })
let loadedScope: string | undefined
watch(() => props.draft, () => { selected.value = 0; dismissed.value = false })
watch([visible, () => props.scope, () => props.connected], async () => {
  const request = ++generation
  if (!visible.value || !props.connected) return
  if (loadedScope === props.scope) return
  choices.value = []
  loading.value = true
  error.value = ''
  try {
    const result = await props.load()
    if (request !== generation) return
    choices.value = result
    loadedScope = props.scope
  } catch (reason) {
    if (request === generation) error.value = reason instanceof Error ? reason.message : 'Could not load commands.'
  } finally { if (request === generation) loading.value = false }
}, { immediate: true })
function choose(index: number) {
  const choice = matches.value[index]
  if (choice) emit('select', `${choice.name} `)
}
function keydown(event: KeyboardEvent) {
  if (!visible.value || event.isComposing) return false
  if (event.key === 'Escape') { dismissed.value = true; event.preventDefault(); return true }
  if (!matches.value.length) return false
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    selected.value = (selected.value + (event.key === 'ArrowDown' ? 1 : -1) + matches.value.length) % matches.value.length
    document.getElementById(optionId(selected.value))?.scrollIntoView?.({ block: 'nearest' })
    return true
  }
  if (event.key === 'Tab' || event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); choose(selected.value); return true }
  return false
}
const activeId = computed(() => visible.value && matches.value[selected.value] ? optionId(selected.value) : undefined)
defineExpose({ keydown, visible, activeId, listId })
</script>

<template>
  <section v-if="visible" ref="picker" class="slash-picker" :style="placement" aria-label="Slash commands">
    <p v-if="!connected">Connect to Hermes to load commands.</p>
    <p v-else-if="loading" role="status">Loading commands…</p>
    <p v-else-if="error" role="status">{{ error }}</p>
    <template v-else>
      <div v-if="matches.length" :id="listId" role="listbox" aria-label="Commands">
        <button v-for="(choice, index) in matches" :id="optionId(index)" :key="choice.name" type="button" role="option" :aria-selected="index === selected" :class="{ selected: index === selected }" @mousedown.prevent @click="choose(index)">
          <strong>{{ choice.name }}</strong><span>{{ choice.description }}</span>
        </button>
      </div>
      <p v-else>No matching commands. You can still run a command by name.</p>
    </template>
  </section>
</template>

<style scoped>
.slash-picker { display: flex; flex-direction: column; box-sizing: border-box; overflow: hidden; border: 1px solid var(--border); border-radius: 12px; background: var(--panel); box-shadow: 0 8px 30px #0002; padding: 6px; z-index: 5; }
.slash-picker [role=listbox] { min-height: 0; max-height: 280px; overflow: auto; }
.slash-picker button { display: flex; align-items: baseline; gap: 16px; width: 100%; text-align: left; border: 0; background: transparent; padding: 9px 10px; border-radius: 7px; }
.slash-picker button.selected, .slash-picker button:hover { background: var(--hover); }
.slash-picker strong { flex-shrink: 0; font: 550 12px ui-monospace, monospace; }
.slash-picker span { color: var(--muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.slash-picker p { margin: 8px; color: var(--muted); font-size: 12px; }
</style>
