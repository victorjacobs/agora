<script setup lang="ts">
import { computed } from 'vue'
import { taskRunning, type BackgroundTask } from './hermes/tasks'

const props = defineProps<{ tasks: BackgroundTask[]; error: string; connected: boolean }>()
const labels: Record<string, string> = {
  queued: 'Queued', running: 'Running', working: 'Running', starting: 'Starting',
  completed: 'Completed', failed: 'Failed', error: 'Failed', timeout: 'Timed out',
  interrupted: 'Interrupted', unknown: 'No longer in live roster',
}
const failed = (task: BackgroundTask) => ['failed', 'error', 'timeout'].includes(task.status)
const category = (task: BackgroundTask) => {
  if (taskRunning(task)) return props.connected ? 'active' : 'unknown'
  if (failed(task)) return 'failed'
  return ['completed', 'interrupted'].includes(task.status) ? task.status : 'unknown'
}
const counts = computed(() => ['active', 'failed', 'unknown', 'interrupted', 'completed'].map(label => ({
  label, count: props.tasks.filter(task => category(task) === label).length,
})).filter(row => row.count))
const statusLabel = (task: BackgroundTask) => !props.connected && taskRunning(task)
  ? `Unknown (last: ${labels[task.status] || task.status})` : labels[task.status] || task.status
</script>

<template>
  <section v-if="tasks.length || error" class="background-tasks" aria-label="Background tasks">
    <details>
      <summary class="subagents-summary">
        <span class="subagents-title">Subagents</span>
        <span class="task-counts" role="status">
          <span v-for="row in counts" :key="row.label" class="task-count" :class="row.label">{{ row.count }} {{ row.label }}</span>
        </span>
        <span v-if="!connected" class="task-connection">Reconnecting</span>
        <span v-if="error" class="task-error">Error</span>
      </summary>
      <p v-if="!connected" class="task-notice" role="status">Reconnecting. Task status may have changed.</p>
      <p v-if="error" class="task-notice task-error" role="status">{{ error }}</p>
      <ul v-if="tasks.length">
        <li v-for="task in tasks" :key="task.key">
          <details class="task-description">
            <summary>
              <span class="task-indicator" :class="{ running: taskRunning(task) && connected, failed: failed(task) }" aria-hidden="true"></span>
              <span class="task-goal">{{ task.goal }}</span>
              <span class="task-status" :class="category(task)">{{ statusLabel(task) }}</span>
              <span class="task-expand" aria-hidden="true">›</span>
            </summary>
            <p v-if="task.model || task.toolCount !== undefined || task.tool || task.parentId" class="task-meta">
              <span v-if="task.parentId">Nested task</span>
              <span v-if="task.model">{{ task.model }}</span>
              <span v-if="task.toolCount !== undefined">{{ task.toolCount }} tool {{ task.toolCount === 1 ? 'call' : 'calls' }}</span>
              <span v-if="task.tool">{{ task.tool }}</span>
            </p>
            <template v-if="task.summary">
              <p class="task-output-label">{{ failed(task) ? 'Error details' : 'Result' }}</p>
              <pre>{{ task.summary }}</pre>
            </template>
          </details>
        </li>
      </ul>
    </details>
  </section>
</template>

<style scoped>
.background-tasks { min-width: 0; margin: 8px 0; color: var(--muted); font-size: 12px; }
summary { cursor: pointer; list-style: none; }
summary::-webkit-details-marker { display: none; }
summary:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; border-radius: 3px; }
summary:hover { color: var(--text); }
.subagents-summary { display: flex; align-items: center; gap: 8px; min-height: 28px; overflow-x: auto; white-space: nowrap; }
.subagents-summary::before { content: '›'; flex-shrink: 0; width: 10px; text-align: center; color: var(--primary); }
details[open] > .subagents-summary::before { transform: rotate(90deg); }
.subagents-title { color: var(--primary); font-weight: 500; }
.task-counts { display: flex; gap: 8px; }
.task-count, .task-connection, .task-error { font-size: 11px; }
.task-count.failed, .task-status.failed, .task-error { color: var(--error); }
.task-count.unknown, .task-count.interrupted, .task-status.unknown, .task-status.interrupted, .task-connection { color: var(--warning-text); }
.task-notice { margin: 4px 0 8px 18px; white-space: pre-wrap; overflow-wrap: anywhere; }
ul { list-style: none; padding: 0 0 0 12px; margin: 2px 0 0 4px; border-left: 1px solid var(--border); }
li, .task-description { min-width: 0; }
.task-description > summary { display: flex; align-items: center; gap: 8px; min-height: 30px; }
.task-goal { flex: 1; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--text); }
.task-description[open] > summary { align-items: baseline; }
.task-description[open] .task-goal { white-space: pre-wrap; overflow-wrap: anywhere; }
.task-status { flex-shrink: 0; font-size: 11px; }
.task-expand { flex-shrink: 0; color: var(--primary); }
.task-description[open] .task-expand { transform: rotate(90deg); }
.task-indicator { width: 7px; height: 7px; border-radius: 50%; background: var(--muted); flex-shrink: 0; align-self: flex-start; margin-top: 11px; }
.task-indicator.running { background: transparent; border: 2px solid var(--border); border-top-color: var(--primary); animation: task-spin 1s linear infinite; }
.task-indicator.failed { background: var(--error); }
.task-meta { display: flex; gap: 8px; flex-wrap: wrap; margin: 4px 0 8px 15px; font-size: 11px; overflow-wrap: anywhere; }
.task-output-label { margin: 8px 0 4px 15px; font-size: 11px; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 240px; overflow: auto; font-size: 12px; margin: 0 0 8px 15px; color: var(--secondary-text); }
@keyframes task-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .task-indicator.running { animation: none; } }
@media (pointer: coarse) {
  .subagents-summary, .task-description > summary { min-height: 44px; }
  .task-indicator { margin-top: 18px; }
}
</style>
