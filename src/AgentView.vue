<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ChatSurface from './ChatSurface.vue'
import { markdownExcerpt } from './markdown'
import type { AgentChannel, AgentChannelState, AgentEntry } from './hermes/agent-channel'
import type { SessionRow } from './hermes/types'
const props = defineProps<{ channel: AgentChannel; state: AgentChannelState; mobile: boolean; keyboardVisible: boolean; active: boolean; status: (session: SessionRow) => string | undefined }>()
const emit = defineEmits<{ classic: [session: SessionRow]; focus: []; blur: [] }>()
const feed = ref<HTMLElement>()
const following = ref(true)
function trackFeed() { const element = feed.value; if (element) following.value = element.scrollHeight - element.scrollTop - element.clientHeight < 100 }
const selected = computed(() => props.state.threads.get(props.state.selected))
const userName = computed(() => props.state.root?.state.authRequired && props.state.root.state.identity !== 'Signed in' ? props.state.root.state.identity || 'You' : 'You')
const visible = new Set<string>()
let observer: IntersectionObserver | undefined
let timer: ReturnType<typeof setInterval> | undefined
function observe() {
  observer?.disconnect()
  feed.value?.querySelectorAll<HTMLElement>('[data-agent-id]').forEach(element => observer?.observe(element))
}
function client(entry: AgentEntry) { return props.state.threads.get(entry.id) }
function ask(entry: AgentEntry) { return client(entry)?.state.messages.find(message => message.role === 'user')?.text || entry.ask || 'Loading chat…' }
function preview(entry: AgentEntry) { return markdownExcerpt(client(entry)?.state.messages.filter(message => message.role === 'assistant' && !message.tool).at(-1)?.text || entry.preview || '') }
function status(entry: AgentEntry) {
  const state = client(entry)?.state
  if (state) return state.connection !== 'ready' ? 'Unknown' : state.requests.length || state.approvals.length ? 'Waiting for input' : state.running ? 'Running' : ''
  const status = props.status({ id: entry.id })
  return status === 'working' ? 'Running' : status === 'waiting' ? 'Waiting for input' : ''
}
function day(entry: AgentEntry) { return new Date(entry.created).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) }
watch(() => [props.state.entries.length, ...props.state.entries.map(entry => entry.preview), props.active], async () => {
  await nextTick()
  if (!props.active) return
  observe()
  if (following.value && feed.value) feed.value.scrollTop = feed.value.scrollHeight
}, { flush: 'post' })
onMounted(() => {
  observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const id = (entry.target as HTMLElement).dataset.agentId!
      if (entry.isIntersecting) { visible.add(id); void props.channel.preview(id) }
      else visible.delete(id)
    }
  }, { root: feed.value, rootMargin: '120px' })
  observe()
  timer = setInterval(() => {
    props.channel.trim()
    if (props.active && document.visibilityState === 'visible') void props.channel.refresh().then(() => {
      if (props.active && !props.state.error) for (const id of visible) void props.channel.preview(id, true)
    })
  }, 15000)
})
onBeforeUnmount(() => { observer?.disconnect(); clearInterval(timer) })
</script>
<template>
  <div class="agent-workspace" :class="{ 'agent-thread-open': state.selected }">
    <section class="agent-channel" aria-label="Agent channel">
      <div v-if="state.error" class="banner warning" role="alert"><span>{{ state.error }}</span><button v-if="!state.recovery" :disabled="state.loading" @click="channel.enable()">Retry</button></div>
      <div v-if="state.root && state.root.state.connection !== 'ready' && !state.error" class="banner warning" role="status"><span>{{ state.root.state.error || 'Connecting to Hermes…' }}</span><button v-if="state.root.state.connection === 'failed'" @click="state.root.connect()">Reconnect</button></div>
      <div v-if="state.recovery" class="agent-recovery">
        <button v-if="state.recovery.state.selected" @click="emit('classic', { id: state.recovery.state.selected, profile: state.recovery.state.profile })">Check in classic chat</button>
        <button v-if="state.recovery.state.selected && state.recoveryKind !== 'unsent'" :disabled="state.busy" @click="channel.recoverMapping()">Recover Agent reference</button>
        <button v-if="state.recoveryKind === 'unsent'" :disabled="state.busy" @click="channel.resumeDraft()">Keep editing draft</button>
        <p class="muted">{{ state.recoveryKind === 'unsent' ? 'The ask was not accepted. Your draft is retained.' : 'The ask was not retried. Recovery verifies the stored ask before adding its reference.' }}</p>
      </div>
      <div ref="feed" class="agent-feed" aria-label="Agent asks" tabindex="0" @scroll="trackFeed">
        <p v-if="state.loading && !state.loaded" class="muted" role="status">Loading…</p>
        <p v-else-if="state.loaded && !state.entries.length" class="muted">What are we getting into?</p>
        <button v-if="state.hasMore" class="load-more" :disabled="state.loading" @click="channel.refresh(true)">Load older asks</button>
        <template v-for="(entry, index) in state.entries" :key="entry.id">
          <h2 v-if="index === 0 || day(state.entries[index - 1]!) !== day(entry)" class="agent-day">{{ day(entry) }}</h2>
          <article class="agent-ask" :class="{ selected: state.selected === entry.id }" :data-agent-id="entry.id">
            <p class="agent-question"><span class="agent-byline"><time :datetime="new Date(entry.created).toISOString()">{{ new Date(entry.created).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }}</time><strong>{{ userName }}</strong></span> <span>{{ ask(entry) }}</span></p>
            <p v-if="preview(entry)" class="agent-preview"><strong class="message-author">Hermes</strong> <span>{{ preview(entry) }}</span></p>
            <p v-if="entry.error" class="muted" role="status">{{ entry.error }} <button class="text-button" @click="channel.preview(entry.id)">Retry preview</button></p>
            <div class="agent-ask-actions"><button class="text-button" @click="channel.open(entry.id)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6 4V6a2 2 0 0 1 2-2Z" /></svg>Open thread</button><span v-if="status(entry)" class="muted" role="status"><span v-if="status(entry) === 'Running'" class="session-indicator" aria-hidden="true"></span>{{ status(entry) }}</span></div>
          </article>
        </template>
      </div>
      <ChatSurface v-if="state.root" :state="state.root.state" :chat="state.root" :mobile="mobile" :keyboard-visible="keyboardVisible" :disabled="state.busy || Boolean(state.recovery) || !state.loaded" :lock-draft="state.busy || Boolean(state.recovery)" :slash-commands="false" composer-only compact input-id="agent-root" placeholder="Message Agent…" input-label="Message Agent" :submit="() => channel.launch()" @focus="emit('focus')" @blur="emit('blur')" />
    </section>
    <section v-if="state.selected" class="agent-thread" aria-label="Agent thread">
      <header v-if="!mobile" class="agent-thread-header"><button class="text-button" aria-label="Close thread" @click="channel.close()"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m14 5-7 7 7 7" /></svg>{{ mobile ? 'Agent' : 'Close' }}</button><h2>Thread</h2><button v-if="selected" class="text-button" @click="emit('classic', { id: selected.state.selected, profile: selected.state.profile })">Open chat</button></header>
      <p v-if="!selected" class="muted agent-thread-loading" role="status">Opening thread…</p>
      <template v-else>
        <div v-if="selected.state.error" class="banner warning" role="alert">{{ selected.state.error }}<button v-if="selected.state.connection === 'failed'" @click="selected.connect()">Reconnect</button></div>
        <div v-if="selected.state.uncertain" class="banner warning" role="alert">The last send may have reached Hermes. Check the chat before sending again.<button :disabled="selected.state.connection !== 'ready'" @click="selected.acknowledgeUncertain()">I’ve checked; keep editing</button></div>
        <ChatSurface :key="state.selected" :state="selected.state" :chat="selected" :mobile="mobile" :keyboard-visible="keyboardVisible" inline-reply input-id="agent-reply" placeholder="Reply in thread…" input-label="Reply in thread" @focus="emit('focus')" @blur="emit('blur')" />
      </template>
    </section>
  </div>
</template>
