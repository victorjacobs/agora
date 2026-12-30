<script setup lang="ts">
import { computed, reactive, nextTick, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import type { ChatClient, ChatState } from './hermes/chat'
import { conversationTimeline } from './hermes/transcript'
import { timelineDays } from './hermes/message-time'
import { taskRunning } from './hermes/tasks'
import { isMemoryApproval } from './hermes/memory'
import ConversationTurn from './ConversationTurn.vue'
import BackgroundTasks from './BackgroundTasks.vue'
import ChatProcesses from './ChatProcesses.vue'
import RequestCard from './RequestCard.vue'
import MemoryApprovalCard from './MemoryApprovalCard.vue'
import CommandApprovalCard from './CommandApprovalCard.vue'
import ImageAttachments from './ImageAttachments.vue'
import SlashCommands from './SlashCommands.vue'
import ComposerSettings from './ComposerSettings.vue'
const props = withDefaults(defineProps<{ state: ChatState; chat: Pick<ChatClient, keyof ChatClient>; mobile: boolean; keyboardVisible?: boolean; disabled?: boolean; composerOnly?: boolean; inlineReply?: boolean; unreadKey?: string; inputId?: string; placeholder?: string; inputLabel?: string; lockDraft?: boolean; slashCommands?: boolean; submit?: () => Promise<void> }>(), { inputId: 'prompt', placeholder: 'Message Hermes…', inputLabel: 'Message Hermes', slashCommands: true })
const emit = defineEmits<{ focus: []; blur: []; following: [value: boolean] }>()
const transcript = ref<HTMLElement>()
const scrolling = ref<HTMLElement>()
const composer = ref<HTMLTextAreaElement>()
const transcriptContent = ref<HTMLElement>()
const footer = ref<HTMLElement>()
let resizeObserver: ResizeObserver | undefined
const attachments = ref<InstanceType<typeof ImageAttachments>>()
const slashPicker = ref<InstanceType<typeof SlashCommands>>()
const composerFocused = ref(false)
const composerPointer = window.matchMedia('(pointer: coarse)')
const following = ref(true)
let holdPosition = props.state.running
let awaitingHistory = !props.state.messages.length
let scrollRevision = 0
watch(() => [props.state.running, props.state.connection], ([running, connection]) => {
  if (!running || connection !== 'ready') return
  holdPosition = true
  // Suspend read acknowledgements before parents can observe a newly appended reply.
  if (!awaitingHistory) { following.value = false; emit('following', false) }
}, { flush: 'sync' })
const inlineScrolling = computed(() => props.inlineReply && !props.mobile)
const userName = computed(() => props.state.authRequired && props.state.identity !== 'Signed in' ? props.state.identity || 'You' : 'You')
const showingThinking = computed(() => props.state.running && !props.state.compressing && !props.state.activity && !props.state.messages.some(message => message.tool?.status === 'running'))
const displayedItems = computed(() => conversationTimeline(props.state.messages, props.state.tasks, props.state.running))
const unreadBoundary = ref(props.unreadKey)
watch(() => props.unreadKey, key => { if (key && !unreadBoundary.value) unreadBoundary.value = key }, { flush: 'sync' })
const unreadTurn = computed(() => displayedItems.value.find(item => item.kind === 'turn' && item.turn.blocks.some(block =>
  block.kind === 'text' ? block.message.key === unreadBoundary.value : block.messages.some(message => message.key === unreadBoundary.value),
))?.key)
const daySeparators = computed(() => timelineDays(displayedItems.value))
const activeTurnKey = computed(() => {
  const latest = displayedItems.value.findLast(item => item.kind === 'turn')
  return props.state.running && latest?.kind === 'turn' && latest.turn.role === 'assistant' ? latest.key : undefined
})
const activityChoices = reactive(new Map<string, boolean>())
watch(() => [props.state.selected, props.state.profile], () => activityChoices.clear(), { flush: 'sync' })
// Completion reloads history with durable row keys; keep only a proven same-boundary choice.
watch(displayedItems, (items, previous) => {
  const latest = items.findLast(item => item.kind === 'turn'), prior = previous.findLast(item => item.kind === 'turn')
  if (latest?.kind !== 'turn' || latest.turn.role !== 'assistant' || prior?.kind !== 'turn' || prior.turn.role !== 'assistant' || latest.key === prior.key || !activityChoices.has(prior.key)) return
  const boundary = (rows: typeof items) => rows.findLast(row => row.kind === 'turn' && row.turn.role !== 'assistant')
  const nextBoundary = boundary(items), oldBoundary = boundary(previous)
  if (nextBoundary?.kind !== 'turn' || oldBoundary?.kind !== 'turn') return
  const next = nextBoundary.turn.blocks[0], old = oldBoundary.turn.blocks[0]
  if (next?.kind === 'text' && old?.kind === 'text' && (next.key === old.key || next.message.rowId !== undefined && next.message.rowId === old.message.rowId)) {
    activityChoices.set(latest.key, activityChoices.get(prior.key)!)
    activityChoices.delete(prior.key)
  }
})
const runningTasks = computed(() => props.state.tasks.filter(taskRunning))
const activeProcesses = computed(() => props.state.processes.filter(process => process.status !== 'exited'))
const displayedRequests = computed(() => props.state.requests)
const displayedApprovals = computed(() => props.state.approvals.filter(approval => !props.state.requests.some(request => request.method === 'approval' && approval.request_id && request.params.request_id === approval.request_id)))
const actionsDisabled = computed(() => props.disabled || props.state.connection !== 'ready' || props.state.actionPending || props.state.settingsPending)
function scrollElement() { return inlineScrolling.value ? scrolling.value : transcript.value }
function trackScroll(event?: Event) { if (event) scrollRevision++; const element = scrollElement(); if (element?.clientHeight) following.value = element.scrollHeight - element.scrollTop - element.clientHeight < 2 }
async function scrollToLatest(force = true) { const revision = scrollRevision; await nextTick(); if (revision !== scrollRevision || !force && (holdPosition || !following.value)) return; const element = scrollElement(); if (element && element.scrollTop < element.scrollHeight - element.clientHeight) element.scrollTop = element.scrollHeight; following.value = true }
function visibleHistoryAnchor(element: HTMLElement) {
  const top = element.getBoundingClientRect().top
  const row = [...(transcriptContent.value?.querySelectorAll<HTMLElement>(':scope > .message, :scope > .background-tasks') || [])].find(row => {
    const bounds = row.getBoundingClientRect()
    return bounds.bottom > top && bounds.top < top + element.clientHeight
  })
  return row ? { row, top: row.getBoundingClientRect().top - top } : undefined
}
let olderPosition: { element: HTMLElement; anchor: ReturnType<typeof visibleHistoryAnchor> } | undefined
watch(() => [props.state.selected, props.state.profile], () => { olderPosition = undefined }, { flush: 'sync' })
// Capture before Vue patches the prepend, including any reading movement while it was pending.
watch(displayedItems, () => { if (olderPosition) olderPosition.anchor = visibleHistoryAnchor(olderPosition.element) }, { flush: 'pre' })
async function loadOlder() {
  const element = scrollElement(), selected = props.state.selected, profile = props.state.profile
  if (!element || olderPosition) return
  const position = { element, anchor: visibleHistoryAnchor(element) }
  olderPosition = position
  following.value = false
  try {
    await props.chat.older()
    await nextTick()
    if (olderPosition !== position || selected !== props.state.selected || profile !== props.state.profile || element !== scrollElement()) return
    const anchor = position.anchor
    if (anchor?.row.isConnected && element.contains(anchor.row)) {
      const shift = anchor.row.getBoundingClientRect().top - element.getBoundingClientRect().top - anchor.top
      element.scrollTop += shift
    }
  } finally { if (olderPosition === position) olderPosition = undefined }
}
async function send() {
  const { state, chat } = props
  if (props.disabled) return
  const touch = composerPointer.matches
  if (props.submit) { if (touch) composer.value?.blur(); await props.submit() }
  else {
    if (!state.runtime && state.connection === 'ready' && (state.draft.trim() || state.images.length)) {
      const draft = state.draft, images = state.images
      await chat.newChat(); state.draft = draft; state.images = images
    }
    if (state.running ? !chat.canSteer() : !chat.canSend()) return
    if (touch) composer.value?.blur()
    if (state.running) await chat.steer()
    else { following.value = true; await chat.send() }
  }
  if (!touch) composer.value?.focus()
}
function keepComposerFocus(event: MouseEvent) { if (composerPointer.matches && composerFocused.value && props.keyboardVisible && event.button === 0 && !(event.currentTarget as HTMLButtonElement).disabled) event.preventDefault() }
function composerKey(event: KeyboardEvent) { if (event.key === 'Enter' && composerPointer.matches) return; if (slashPicker.value?.keydown(event)) return; if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); void send() } }
function resizeComposer() {
  const input = composer.value
  if (!input) return
  const height = input.offsetHeight
  input.style.height = 'auto'
  input.style.height = `${Math.min(input.scrollHeight, 240)}px`
  if (props.inlineReply && following.value && input.offsetHeight !== height) void scrollToLatest(false)
}
watch(() => [props.state.messages.length, props.state.messages.at(-1)?.text, props.state.messages.at(-1)?.reasoning?.text, props.state.requests.length, props.state.approvals.length, props.state.compressing, props.state.running, props.state.activity, ...props.state.tasks.map(task => `${task.key}:${task.status}`), ...(props.inlineReply ? [props.state.images.length, props.state.processError, ...props.state.processes.map(process => `${process.id}:${process.status}`)] : [])], (current, previous) => {
  if (current.length === previous.length && current.every((value, index) => value === previous[index])) return
  if (awaitingHistory && props.state.messages.length) { awaitingHistory = false; if (following.value) void scrollToLatest() }
  else if (holdPosition) trackScroll()
  else if (following.value) void scrollToLatest(false)
}, { flush: 'post' })
watch(() => [props.state.selected, props.state.profile], () => { awaitingHistory = !props.state.messages.length; holdPosition = props.state.running; following.value = true; void scrollToLatest() }, { flush: 'sync' })
watch([() => props.state.draft, composer, () => props.mobile, () => props.inlineReply], resizeComposer, { flush: 'post' })
watch(following, value => emit('following', value), { flush: 'post' })
onMounted(() => {
  void scrollToLatest()
  window.addEventListener('resize', resizeComposer)
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => { if (holdPosition) trackScroll(); else if (scrollElement()?.clientHeight) void scrollToLatest(false) })
    for (const element of [scrolling.value, transcript.value, transcriptContent.value, footer.value]) if (element) resizeObserver.observe(element)
  }
  emit('following', following.value)
})
onBeforeUnmount(() => { resizeObserver?.disconnect(); window.removeEventListener('resize', resizeComposer); emit('following', false) })
</script>
<template>
  <div class="chat-surface" :class="{ 'composer-only': composerOnly, 'inline-reply': inlineReply, 'inline-flow': inlineScrolling }">
    <div ref="scrolling" class="chat-scroll" :tabindex="inlineScrolling ? 0 : undefined" :aria-label="inlineScrolling ? 'Chat messages' : undefined" @scroll="inlineScrolling && trackScroll($event)">
      <div v-if="!composerOnly" ref="transcript" class="transcript" :tabindex="inlineScrolling ? undefined : 0" :aria-label="inlineScrolling ? undefined : 'Chat messages'" @scroll="trackScroll">
        <div ref="transcriptContent" class="conversation-width">
          <button v-if="state.hasOlder" class="older-button" :disabled="state.olderLoading || state.connection !== 'ready'" @click="loadOlder">{{ state.olderLoading ? 'Loading…' : '↑ Load older messages' }}</button>
          <div v-if="!state.messages.length && !state.running" class="empty-conversation">
            <h2>What are we getting into?</h2>
            <p>Bring a wild idea, a stubborn bug, or that thing you’ve been putting off.</p>
          </div>
          <template v-for="item in displayedItems" :key="item.key">
            <h2 v-if="daySeparators.has(item.key)" class="chat-day"><time :datetime="daySeparators.get(item.key)!.iso">{{ daySeparators.get(item.key)!.label }}</time></h2>
            <div v-if="item.key === unreadTurn" class="unread-divider" role="separator" aria-label="New replies"><span>New</span></div>
            <ConversationTurn v-if="item.kind === 'turn'" :turn="item.turn" :user-name="userName" :profile="state.profile" :thinking="showingThinking && item.key === activeTurnKey" :running="item.key === activeTurnKey" :status="state.activity" :activity-open="activityChoices.get(item.key) || false" @activity-toggle="activityChoices.set(item.key, $event)" @image-load="scrollToLatest(false)" />
            <BackgroundTasks v-else :tasks="item.tasks" error="" :connected="true" />
          </template>
          <div v-if="!state.compressing && ((!activeTurnKey && (state.activity || state.running)) || displayedRequests.length || displayedApprovals.length)" class="activity" role="status"><span v-if="state.running" class="pulse" aria-hidden="true"></span>{{ displayedRequests.length || displayedApprovals.length ? 'Waiting for your approval or input' : state.activity || 'Working…' }}</div>
          <p v-if="state.taskError && !runningTasks.length" class="muted task-status-error" role="status">{{ state.taskError }}</p>
          <RequestCard v-for="request in displayedRequests" :key="request.id" :request="request" :disabled="actionsDisabled" :dashboard-url="state.endpoint || '/'" @answer="chat.answer(request, $event)" />
          <template v-for="approval in displayedApprovals" :key="approval.request_id || 'pending'">
          <MemoryApprovalCard v-if="isMemoryApproval(approval)" :approval="approval" :disabled="actionsDisabled" @decide="chat.approve(approval, $event)" />
          <CommandApprovalCard v-else :approval="approval" :disabled="actionsDisabled" @decide="chat.approve(approval, $event)" />
          </template>
        </div>
      </div>

      <footer ref="footer" class="composer-footer">
        <div v-if="state.compressing" class="compression-status conversation-width" role="status" :title="state.compressionDetail"><span class="session-indicator" aria-hidden="true"></span><span>Compressing context…</span></div>
        <div v-if="runningTasks.length || activeProcesses.length || state.processError" class="pinned-work conversation-width">
          <div v-if="runningTasks.length" class="pinned-tasks">
            <BackgroundTasks :tasks="runningTasks" :error="state.taskError" :connected="state.connection === 'ready'" />
          </div>
          <ChatProcesses v-if="activeProcesses.length" :key="JSON.stringify([state.profile, state.selected])" :processes="activeProcesses" :connected="state.connection === 'ready'" :error="state.processError" :stopping="state.processStops" :scope="JSON.stringify([state.profile, state.selected])" @stop="chat.stopProcess($event)" @retry="chat.refreshProcesses()" />
          <p v-else-if="state.processError" class="process-status-error" role="status">{{ state.processError }} <button :disabled="state.connection !== 'ready'" @click="chat.refreshProcesses()">Retry status</button></p>
        </div>
        <form class="composer conversation-width" style="position: relative" @submit.prevent="send()" @paste="attachments?.paste($event)" @dragover.prevent @drop="attachments?.drop($event)">
          <ImageAttachments ref="attachments" :images="state.images" :scope="JSON.stringify([state.selected, state.profile])" :disabled="lockDraft || state.sending || state.readingImages || state.running || state.compressing || state.connection !== 'ready'" @add="state.images.push($event)" @remove="state.images = state.images.filter(image => image.id !== $event)" @error="state.error = $event" @busy="state.readingImages = $event" />
          <SlashCommands v-if="slashCommands" ref="slashPicker" :id-prefix="inputId === 'prompt' ? 'slash' : `${inputId}-slash`" :draft="state.draft" :scope="JSON.stringify([state.runtime, state.profile])" :connected="state.connection === 'ready'" :load="() => chat.commands()" @select="state.draft = $event; composer?.focus()" />
          <label class="sr-only" :for="inputId">{{ inputLabel }}</label>
          <textarea :id="inputId" ref="composer" v-model="state.draft" @focus="composerFocused = true; emit('focus')" @blur="composerFocused = false; emit('blur')" :role="slashPicker?.visible ? 'combobox' : undefined" :aria-expanded="slashPicker?.visible ? true : undefined" :aria-controls="slashPicker?.visible ? slashPicker.listId : undefined" :aria-activedescendant="slashPicker?.visible ? slashPicker.activeId : undefined" :aria-autocomplete="slashPicker?.visible ? 'list' : undefined" :readonly="lockDraft" rows="1" enterkeyhint="enter" :placeholder="placeholder" :title="composerPointer.matches ? 'Enter for a new line' : state.running ? 'Enter to steer · Shift + Enter for a new line' : 'Enter to send · Shift + Enter for a new line'" :disabled="state.connection === 'expired' || state.connection === 'closed'" @keydown="composerKey"></textarea>
          <ComposerSettings v-if="!inlineReply" :state="state" @model="chat.chooseModel($event)" @reasoning="chat.chooseReasoning($event)" @confirm="state.modelConfirmation && chat.chooseModel(state.modelConfirmation, true)" @cancel="chat.cancelModelChange()" @retry="chat.refreshSettings()" />
          <div class="composer-bottom">
            <button v-if="state.running" type="button" class="stop" :disabled="actionsDisabled" @click="chat.stop()">■ Stop</button>
            <button v-if="state.running" class="primary send" @mousedown="keepComposerFocus" :disabled="disabled || !chat.canSteer()" type="submit" :aria-label="state.sending ? 'Steering…' : 'Steer'" title="Send guidance to the running turn without interrupting it"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20V4m-7 7 7-7 7 7"/></svg></button>
            <button v-else class="primary send" @mousedown="keepComposerFocus" :disabled="state.runtime ? (!chat.canSend() || disabled) : disabled || state.connection !== 'ready' || state.settingsPending || state.readingImages || (!state.draft.trim() && !state.images.length)" type="submit" :aria-label="state.sending ? 'Sending…' : 'Send'" title="Send"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20V4m-7 7 7-7 7 7"/></svg></button>
          </div>
        </form>
      </footer>
    </div>
    <button v-if="!following && !composerOnly" class="jump-latest" @click="scrollToLatest()">↓ Latest messages</button>
  </div>
</template>
