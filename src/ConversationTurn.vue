<script setup lang="ts">
import { computed } from 'vue'
import type { ConversationTurn } from './hermes/transcript'
import { turnDate } from './hermes/message-time'
import MarkdownMessage from './MarkdownMessage.vue'
import TurnActivity from './TurnActivity.vue'
import { generatedImage } from './hermes/media'

const props = defineProps<{ turn: ConversationTurn; thinking: boolean; running?: boolean; status?: string; activityOpen?: boolean; profile?: string; userName?: string }>()
const author = computed(() => props.turn.role === 'user' ? props.userName || 'You' : props.turn.role === 'assistant' ? 'Hermes' : '')
const steer = computed(() => props.turn.role === 'user' && props.turn.blocks.some(block => block.kind === 'text' && block.message.kind === 'steer'))
const timestamp = computed(() => {
  if (props.turn.role === 'assistant' && props.running) return
  const date = turnDate(props.turn)
  if (!date) return
  const time = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const
  return { iso: date.toISOString(), label: date.toLocaleTimeString(undefined, time), title: date.toLocaleString(undefined, { ...time, year: 'numeric', month: 'short', day: 'numeric' }) }
})
const completionNotice = computed(() => props.turn.blocks.every(block => block.kind === 'text' && ['async_delegation_complete', 'process_complete'].includes(block.message.kind || '')))
defineEmits<{ imageLoad: []; activityToggle: [open: boolean] }>()
const hasActivity = computed(() => props.turn.role === 'assistant' && props.turn.blocks.some(block => block.kind === 'tools' || block.message.reasoning?.text))
const bodyBlocks = computed(() => props.turn.blocks.filter(block => block.kind === 'tools' ? block.messages.some(tool => generatedImage(tool.text, tool.name)) : block.message.text.trim() || block.message.images?.length || block.message.kind))

</script>

<template>
  <article class="message" :class="[turn.role, { 'completion-notice': completionNotice, 'has-author': author, 'has-timestamp': author && timestamp }]" :aria-label="author || undefined">
    <time v-if="author && timestamp" class="message-time" :datetime="timestamp.iso" :title="timestamp.title">{{ timestamp.label }}</time>
    <div v-if="author" class="message-author">{{ author }}<span v-if="turn.role === 'assistant' && running" class="session-indicator message-activity" role="status" aria-label="Hermes is responding" :title="status || 'Hermes is responding'"></span><span v-if="steer" class="message-modifier"> (steer)</span></div>
    <div v-for="block in bodyBlocks" :key="block.key" class="message-block">
      <div v-if="block.kind === 'text' && block.message.images?.length" class="user-images"><MarkdownMessage v-for="(source, index) in block.message.images" :key="index" :profile="profile" :text="`![Attached image](<${source}>)`" @image-load="$emit('imageLoad')" /></div>
      <template v-if="block.kind === 'tools'">
        <template v-for="tool in block.messages" :key="`image-${tool.key}`">
          <MarkdownMessage :profile="profile" v-if="generatedImage(tool.text, tool.name)" :text="`![Generated image](<${generatedImage(tool.text, tool.name)}>)`" @image-load="$emit('imageLoad')" />
        </template>
      </template>
      <details v-else-if="['async_delegation_complete', 'process_complete'].includes(block.message.kind || '')" class="tool-group task-result">
        <summary>
          <svg class="tool-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m6 4 4 4-4 4" /></svg>
          <span class="task-result-title" :title="String(block.message.metadata?.display_text || '')">{{ block.message.metadata?.display_text || (block.message.kind === 'process_complete' ? 'Background process finished' : 'Background tasks finished') }}</span>
        </summary>
        <div class="tool-outputs">
          <p v-if="typeof block.message.metadata?.task_count === 'number'">{{ block.message.metadata.task_count }} {{ block.message.metadata.task_count === 1 ? 'task' : 'tasks' }} · {{ block.message.metadata.completed_count ?? '—' }} completed · {{ block.message.metadata.failed_count ?? '—' }} failed</p>
          <pre>{{ block.message.text }}</pre>
        </div>
      </details>
      <section v-else-if="block.message.kind === 'slash_command'" class="command-output">
        <h3>{{ block.message.name }}</h3><pre>{{ block.message.text }}</pre>
      </section>
      <template v-else>
        <span v-if="block.message.kind && !steer" class="message-kind">{{ block.message.kind.replaceAll('_', ' ') }}</span>
        <MarkdownMessage :profile="profile" :allow-previews="turn.role === 'assistant'" v-if="['assistant', 'user'].includes(turn.role) && block.message.text.trim()" :text="block.message.text" @image-load="$emit('imageLoad')" />
        <div v-else-if="turn.role === 'other'" class="muted">{{ block.message.text }}</div>

      </template>
    </div>
    <TurnActivity v-if="hasActivity" :turn="turn" :running="!!running" :thinking="thinking" :status="status" :profile="profile" :open="activityOpen" @toggle="$emit('activityToggle', $event)" />
  </article>
</template>

<style scoped>
.message.has-author { position: relative; padding-inline-start: 42px; }
.message-time { position: absolute; inset-inline-start: 0; top: 2px; font-size: 11px; line-height: 24px; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.message-activity { display: inline-block; vertical-align: middle; margin-inline-start: 7px; }
.message-modifier { color: var(--muted); font-size: 12px; font-weight: 400; }
.user-images { display: flex; flex-wrap: wrap; gap: 8px; }
.user-images :deep(img) { max-width: 240px; max-height: 240px; }
.command-output { border: 1px solid var(--border); border-radius: 9px; padding: 12px; background: var(--panel); }
.command-output h3 { margin: 0 0 8px; font: 550 12px ui-monospace, monospace; color: var(--muted); }
.command-output pre { margin: 0; border: 0; padding: 0; background: transparent; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 320px; overflow: auto; font-size: 12px; }
.task-result pre { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 240px; overflow: auto; font-size: 12px; }
.message-block + .message-block { margin-top: 8px; }
.message-kind { display: inline-block; color: var(--muted); margin-bottom: 8px; }
.tool-group > summary { display: flex; align-items: center; gap: 8px; list-style: none; color: var(--secondary-text); cursor: pointer; }
.tool-group > summary::-webkit-details-marker { display: none; }
.tool-chevron { width: 14px; height: 14px; flex-shrink: 0; }
.tool-group[open] .tool-chevron { transform: rotate(90deg); }
.message.completion-notice { margin-bottom: 12px; padding: 0; }
.task-result { background: transparent; border: 0; border-radius: 6px; }
.task-result > summary { padding: 5px 8px; font-size: 11px; }
.task-result > summary > .task-result-title:first-of-type { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 400; }
.task-result[open] { background: var(--panel); }
.task-result[open] > summary > .task-result-title:first-of-type { white-space: normal; }
.task-result .tool-outputs { font-size: 11px; padding: 8px 12px; }
.task-result .tool-outputs p { margin: 0 0 8px; }
.task-result pre { margin: 0; padding: 10px; font-size: 11px; max-height: 180px; }

</style>
