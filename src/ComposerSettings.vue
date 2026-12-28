<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue'
import type { ChatState } from './hermes/chat'
import { reasoningEfforts, type ModelChoice } from './hermes/settings'

const props = defineProps<{ state: ChatState }>()
const emit = defineEmits<{ model: [choice: ModelChoice]; reasoning: [effort: string]; confirm: []; cancel: []; retry: [] }>()
const options = ref<HTMLDialogElement>()
const trigger = ref<HTMLButtonElement>()
const open = ref(false)
const optionsId = useId()
function showOptions() { options.value?.showModal(); open.value = true }
function closeOptions() { if (options.value?.open) options.value.close() }
function closed() { open.value = false; if (trigger.value?.getClientRects().length) trigger.value.focus() }
// Decisions and failures belong in the composer, never hidden behind options.
watch(() => [props.state.selected, props.state.profile, props.state.modelConfirmation, props.state.settingsError], closeOptions)
onBeforeUnmount(closeOptions)
const disabled = computed(() => props.state.connection !== 'ready' || props.state.running || props.state.compressing || props.state.sending || props.state.actionPending || props.state.settingsPending || Boolean(props.state.modelConfirmation))
const key = (provider: string, model: string) => JSON.stringify([provider, model])
const current = computed(() => key(props.state.provider, props.state.model))
const currentListed = computed(() => props.state.modelProviders.some(provider => provider.slug === props.state.provider && provider.models.includes(props.state.model)))
const capability = computed(() => props.state.modelProviders.find(provider => provider.slug === props.state.provider)?.capabilities?.[props.state.model])
const reasoningTitle = computed(() => props.state.reasoningWire && props.state.reasoningWire !== props.state.reasoning ? `Hermes sends ${props.state.reasoningWire} for this model and provider.` : 'Reasoning effort for this chat')
const labels: Record<string, string> = { none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra' }

function chooseModel(event: Event) {
  const select = event.target as HTMLSelectElement
  const [provider, model] = JSON.parse(select.value) as [string, string]
  emit('model', { provider, model })
  select.value = current.value
}
function chooseReasoning(event: Event) {
  const select = event.target as HTMLSelectElement
  emit('reasoning', select.value)
  select.value = props.state.reasoning
}
</script>

<template>
  <button ref="trigger" type="button" class="composer-options-trigger" aria-label="Message options" title="Message options" aria-haspopup="dialog" :aria-controls="optionsId" :aria-expanded="open" :aria-busy="state.settingsPending" @click="showOptions"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3" fill="var(--surface)"/><circle cx="15" cy="17" r="3" fill="var(--surface)"/></svg></button>
  <dialog :id="optionsId" ref="options" class="composer-options-dialog" aria-label="Message options" @close="closed" @click="($event.target === options) && closeOptions()">
    <h2>Message options</h2>
    <div class="composer-settings">
      <label class="setting-control">
        <span>Model</span>
        <select aria-label="Model" :title="state.model" :value="current" :disabled="disabled || state.settingsLoading || !state.modelProviders.length" @change="chooseModel">
          <option v-if="!currentListed" :value="current" disabled>{{ state.model || (state.settingsLoading ? 'Loading…' : 'Default') }}</option>
          <optgroup v-for="provider in state.modelProviders" :key="provider.slug" :label="provider.name">
            <option v-for="model in provider.models" :key="model" :value="key(provider.slug, model)" :disabled="provider.authenticated === false || provider.unavailable_models?.includes(model)">{{ model }}</option>
          </optgroup>
        </select>
      </label>
      <label class="setting-control" :title="reasoningTitle">
        <span>Reasoning effort</span>
        <select aria-label="Reasoning effort" :value="state.reasoning" :disabled="disabled || state.settingsLoading || !state.reasoning || capability?.reasoning === false" @change="chooseReasoning">
          <option v-if="!reasoningEfforts.includes(state.reasoning)" :value="state.reasoning" disabled>{{ state.reasoning || 'Default' }}</option>
          <option v-for="effort in reasoningEfforts" :key="effort" :value="effort" :disabled="effort === 'none' && capability?.can_disable_reasoning === false">{{ labels[effort] }}</option>
        </select>
      </label>
    </div>
    <p v-if="state.settingsPending" class="settings-note" role="status">Applying…</p>
    <p v-if="state.reasoningWire && state.reasoningWire !== state.reasoning" class="settings-note" :title="reasoningTitle">Uses {{ state.reasoningWire }}</p>
    <button type="button" class="options-done" @click="closeOptions">Done</button>
  </dialog>
  <div v-if="state.modelConfirmation || state.settingsError || state.settingsNotice" class="composer-feedback">
    <div v-if="state.modelConfirmation" class="settings-confirmation" role="status">
      <p>{{ state.modelConfirmation.message }}</p>
      <div class="button-row"><button type="button" :disabled="state.settingsPending || state.connection !== 'ready'" @click="$emit('confirm')">Switch model</button><button type="button" @click="$emit('cancel')">Cancel</button></div>
    </div>
    <p v-if="state.settingsError" class="settings-error" role="alert">{{ state.settingsError }} <button type="button" class="text-button" :disabled="disabled" @click="$emit('retry')">Refresh choices</button></p>
    <p v-else-if="state.settingsNotice" class="settings-note" role="status">{{ state.settingsNotice }}</p>
  </div>
</template>

<style scoped>
.composer-options-dialog { width: min(420px, calc(100% - 24px)); max-height: calc(100dvh - 24px); overflow-y: auto; padding: 20px; }
.composer-options-dialog h2 { font: 20px/1.3 'DM Sans', sans-serif; margin-bottom: 16px; }
.composer-settings { display: flex; flex-direction: column; gap: 12px; }
.setting-control { display: flex; flex-direction: column; gap: 6px; min-width: 0; font-size: 13px; }
.setting-control:has(select:disabled) { opacity: .5; }
select { width: 100%; min-width: 0; min-height: 44px; padding: 8px; border: 1px solid var(--border); background: var(--surface); color: var(--text); border-radius: 7px; font-size: 16px; cursor: pointer; }
select:disabled { cursor: not-allowed; }
option, optgroup { background: var(--surface); color: var(--text); }
.options-done { display: block; min-height: 44px; margin: 20px 0 0 auto; }
.composer-feedback { grid-column: 1 / -1; grid-row: 3; min-width: 0; overflow-wrap: anywhere; }
.settings-note, .settings-error, .settings-confirmation { font-size: 11px; color: var(--muted); }
p { margin: 0 0 8px; }
.composer-feedback p:last-child { margin-bottom: 0; }
.settings-error { color: var(--warning-text); }
.settings-confirmation { padding: 10px; margin-top: 8px; border: 1px solid var(--warning-border); border-radius: 8px; background: var(--warning); color: var(--warning-text); }
.settings-confirmation .button-row { margin-top: 6px; }
.settings-confirmation button { padding: 4px 8px; font-size: 11px; }
@media (max-width: 760px) { .settings-confirmation button, .settings-error button { min-height: 44px; } }
</style>
