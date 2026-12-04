<script setup lang="ts">
import { computed } from 'vue'
import type { ConversationTurn } from './hermes/transcript'
import type { Message } from './hermes/types'
import MarkdownMessage from './MarkdownMessage.vue'

const props = defineProps<{ turn: ConversationTurn; running: boolean; thinking: boolean; status?: string; profile?: string; open?: boolean }>()
defineEmits<{ toggle: [open: boolean] }>()
type ActivityEntry = { kind: 'tool' | 'reasoning'; key: string; message: Message }
const entries = computed(() => props.turn.blocks.flatMap<ActivityEntry>(block => block.kind === 'tools'
  ? block.messages.map(message => ({ kind: 'tool' as const, key: message.key, message }))
  : block.message.reasoning?.text ? [{ kind: 'reasoning' as const, key: block.key, message: block.message }] : []))
const tools = computed(() => entries.value.filter(entry => entry.kind === 'tool'))
const currentTool = computed(() => props.running ? tools.value.findLast(entry => entry.message.tool?.status === 'running')?.message : undefined)
const label = computed(() => {
  if (currentTool.value) return [`Running ${currentTool.value.name || 'tool'}`, currentTool.value.tool?.context].filter(Boolean).join(' · ')
  if (props.running) return props.thinking && entries.value.at(-1)?.message.reasoning?.active ? 'Thinking…' : props.status || 'Working…'
  return tools.value.length ? `Activity · ${tools.value.length} tool ${tools.value.length === 1 ? 'call' : 'calls'}` : 'Activity'
})
</script>

<template>
  <details class="turn-activity" :open="open" @toggle="$emit('toggle', ($event.target as HTMLDetailsElement).open)">
    <summary :title="label"><span v-if="running" class="session-indicator tool-spinner" aria-hidden="true"></span><span :role="running ? 'status' : undefined">{{ label }}</span></summary>
    <ol class="activity-log">
      <li v-for="entry in entries" :key="entry.key">
        <details class="activity-entry">
          <summary>
            <span>{{ entry.kind === 'reasoning' ? 'Reasoning' : entry.message.name || 'Tool output' }}</span>
            <span v-if="entry.kind === 'tool' && entry.message.tool" class="activity-meta">{{ entry.message.tool.status === 'completed' ? 'Completed' : running && entry.message.tool.status === 'running' ? 'Running' : 'Tool call' }}<template v-if="entry.message.tool.duration !== undefined"> · {{ entry.message.tool.duration.toFixed(1) }}s</template></span>
          </summary>
          <div class="activity-content">
            <div v-if="entry.kind === 'reasoning'" class="activity-reasoning"><MarkdownMessage :text="entry.message.reasoning!.text" :profile="profile" /></div>
            <template v-else>
              <p v-if="entry.message.tool?.context">{{ entry.message.tool.context }}</p>
              <details v-if="entry.message.tool?.args" class="tool-arguments"><summary>Arguments</summary><pre>{{ entry.message.tool.args }}</pre></details>
              <p v-if="entry.message.tool?.summary">{{ entry.message.tool.summary }}</p>
              <pre v-if="entry.message.text.trim()">{{ entry.message.text }}</pre>
              <p v-else class="muted">{{ running && entry.message.tool?.status === 'running' ? 'Waiting for output…' : 'No output.' }}</p>
            </template>
          </div>
        </details>
      </li>
      <li v-if="!entries.length" class="activity-empty">Hermes hasn’t provided an activity log.</li>
    </ol>
  </details>
</template>

<style scoped>
.turn-activity { margin-top: 8px; color: var(--muted); font-size: 12px; min-width: 0; }
summary { cursor: pointer; }
.turn-activity > summary { display: flex; align-items: center; gap: 7px; list-style: none; min-height: 28px; width: fit-content; max-width: 100%; }
.turn-activity > summary::-webkit-details-marker { display: none; }
.turn-activity > summary::before { content: '›'; flex-shrink: 0; width: 10px; text-align: center; }
.turn-activity[open] > summary::before { transform: rotate(90deg); }
.turn-activity > summary > span:last-child { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
summary:hover { color: var(--text); }
.activity-log { list-style: none; margin: 4px 0 0 4px; padding: 0 0 0 12px; border-left: 1px solid var(--border); }
.activity-log > li { min-width: 0; }
.activity-entry > summary { display: flex; align-items: baseline; gap: 10px; padding: 6px 0; list-style: none; }
.activity-entry > summary::-webkit-details-marker { display: none; }
.activity-entry > summary > span:first-child::before { content: '+'; display: inline-block; width: 15px; color: var(--muted); }
.activity-entry[open] > summary > span:first-child::before { content: '−'; }
.activity-meta { margin-left: auto; font-size: 11px; white-space: nowrap; }
.activity-content { margin: 0 0 8px 15px; color: var(--secondary-text); overflow-wrap: anywhere; }
.activity-content p { margin: 0 0 6px; white-space: pre-wrap; }
.activity-content pre { margin: 6px 0; padding: 8px; font-size: 11px; max-height: 280px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
.activity-reasoning { max-height: 320px; overflow: auto; font-size: 13px; }
.tool-arguments > summary { font-size: 11px; }
.activity-empty { padding: 6px 0; }
</style>
