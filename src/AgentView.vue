<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ChatSurface from './ChatSurface.vue'
import ThreadModel from './ThreadModel.vue'
import { agentReplyCount } from './hermes/agent-channel'
import type { AgentChannel, AgentChannelState, AgentEntry } from './hermes/agent-channel'
import type { SessionRow } from './hermes/types'
const props = defineProps<{ channel: AgentChannel; state: AgentChannelState; mobile: boolean; keyboardVisible: boolean; active: boolean; status: (session: SessionRow) => string | undefined }>()
const emit = defineEmits<{ classic: [session: SessionRow]; focus: []; blur: [] }>()
const feed = ref<HTMLElement>()
const feedContent = ref<HTMLElement>()
const following = ref(true)
function trackFeed() { const element = feed.value; if (props.active && element?.clientHeight) following.value = element.scrollHeight - element.scrollTop - element.clientHeight < 100 }
async function followFeed() {
  await nextTick()
  const element = feed.value
  if (props.active && following.value && element?.clientHeight) element.scrollTop = element.scrollHeight
}
const selected = computed(() => props.state.threads.get(props.state.selected))
const threadLoading = computed(() => !selected.value || selected.value.state.selected !== props.state.selected || !selected.value.state.messages.length && ['connecting', 'recovering', 'reconnecting'].includes(selected.value.state.connection))
const threadFollowing = ref(false)
const documentVisible = ref(document.visibilityState === 'visible')
function trackVisibility() { documentVisible.value = document.visibilityState === 'visible' }
watch(() => [props.active, documentVisible.value, threadFollowing.value, props.state.selected, selected.value?.state.connection, threadLoading.value], () => {
  props.channel.setReading(props.active && documentVisible.value && threadFollowing.value && !threadLoading.value ? props.state.selected : '')
}, { flush: 'post' })
const userName = computed(() => props.state.root?.state.authRequired && props.state.root.state.identity !== 'Signed in' ? props.state.root.state.identity || 'You' : 'You')
const visible = new Set<string>()
let observer: IntersectionObserver | undefined
let resizeObserver: ResizeObserver | undefined
let timer: ReturnType<typeof setInterval> | undefined
function observe() {
  observer?.disconnect()
  feed.value?.querySelectorAll<HTMLElement>('[data-agent-id]').forEach(element => observer?.observe(element))
}
function client(entry: AgentEntry) { return props.state.threads.get(entry.id) }
function ask(entry: AgentEntry) {
  if (entry.ask !== undefined) return entry.ask
  if (!props.state.summaryCache) return 'Loading chat…'
  return entry.cachedAt ? 'First message unavailable' : 'Loading first message…'
}
function replies(entry: AgentEntry) {
  const count = agentReplyCount(entry, client(entry)?.state)
  return count === undefined ? 'Replies' : count === 0 ? 'Reply' : count === 1 ? '1 reply' : `${count} replies`
}
function status(entry: AgentEntry) {
  const state = client(entry)?.state
  if (state && ['failed', 'expired', 'closed', 'reconnecting'].includes(state.connection)) return 'Unknown'
  if (state?.connection === 'ready' && state.selected === entry.id) return state.requests.length || state.approvals.length ? 'Waiting for input' : state.running ? 'Running' : ''
  const status = props.status({ id: entry.id })
  return status === 'working' ? 'Running' : status === 'waiting' ? 'Waiting for input' : ''
}
function day(entry: AgentEntry) { return new Date(entry.created).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) }
function loadOlder() { following.value = false; return props.channel.refresh(true) }
let readingAnchor: HTMLElement | undefined
watch(() => ({ root: props.state.root, rows: props.state.entries.map(entry => [entry.id, entry.ask, entry.error, replies(entry), entry.unread, status(entry)] as const) }), async (current, previous) => {
  if (current.root !== previous.root || following.value) { readingAnchor = undefined; return }
  if (!props.active) return
  if (current.rows.length === previous.rows.length && current.rows.every((row, index) => row.every((value, field) => value === previous.rows[index]?.[field]))) return
  const known = new Set(previous.rows.map(row => row[0]))
  if (!current.rows.some(row => known.has(row[0]))) return
  const element = feed.value, root = current.root
  if (!element?.clientHeight) return
  const bounds = element.getBoundingClientRect()
  const visible = [...element.querySelectorAll<HTMLElement>('[data-agent-id]')].filter(row => {
    const rect = row.getBoundingClientRect()
    return rect.bottom > bounds.top && rect.top < bounds.bottom
  })
  const anchor = readingAnchor && visible.includes(readingAnchor) ? readingAnchor : visible.find(row => row.getBoundingClientRect().top >= bounds.top) || visible[0]
  if (!anchor) return
  readingAnchor = anchor
  // Measure before rendering; native anchoring may follow a clipped preview instead.
  const offset = anchor.getBoundingClientRect().top - bounds.top
  await nextTick()
  if (feed.value === element && props.state.root === root && props.active && element.clientHeight && anchor.isConnected) {
    element.scrollTop += anchor.getBoundingClientRect().top - element.getBoundingClientRect().top - offset
  }
})
watch(() => [props.state.entries.length, props.active], () => {
  if (!props.active) return
  observe()
  void followFeed()
}, { flush: 'post' })
onMounted(() => {
  document.addEventListener('visibilitychange', trackVisibility)
  observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const id = (entry.target as HTMLElement).dataset.agentId!
      if (entry.isIntersecting) { visible.add(id); void props.channel.preview(id) }
      else visible.delete(id)
    }
  }, { root: feed.value, rootMargin: '120px' })
  resizeObserver = new ResizeObserver(() => { void followFeed() })
  if (feed.value) resizeObserver.observe(feed.value)
  if (feedContent.value) resizeObserver.observe(feedContent.value)
  observe()
  void followFeed()
  timer = setInterval(() => {
    props.channel.trim()
    if (props.active && document.visibilityState === 'visible') void props.channel.refresh().then(() => {
      if (props.active && !props.state.error && !props.state.summaryCache) for (const id of visible) void props.channel.preview(id, true)
    })
  }, 15000)
})
onBeforeUnmount(() => { observer?.disconnect(); resizeObserver?.disconnect(); clearInterval(timer); document.removeEventListener('visibilitychange', trackVisibility); props.channel.setReading('') })
</script>
<template>
  <div class="agent-workspace" :class="{ 'agent-thread-open': state.selected }">
    <section class="agent-channel" aria-label="Agent channel">
      <div v-if="state.error" class="banner warning" role="alert"><span>{{ state.error }}</span><button v-if="!state.recovery" :disabled="state.loading" @click="channel.enable()">Retry</button></div>
      <div v-if="state.root && state.root.state.connection !== 'ready' && !state.error && (state.root.state.error || !['connecting', 'recovering'].includes(state.root.state.connection))" class="banner warning" role="status"><span>{{ state.root.state.error || 'Connecting to Hermes…' }}</span><button v-if="state.root.state.connection === 'failed'" @click="state.root.connect()">Reconnect</button></div>
      <div v-if="state.recovery" class="agent-recovery">
        <button v-if="state.recovery.state.selected" @click="emit('classic', { id: state.recovery.state.selected, profile: state.recovery.state.profile })">Check in classic chat</button>
        <button v-if="state.recovery.state.selected && state.recoveryKind !== 'unsent'" :disabled="state.busy" @click="channel.recoverMapping()">Recover Agent reference</button>
        <button v-if="state.recoveryKind === 'unsent'" :disabled="state.busy" @click="channel.resumeDraft()">Keep editing draft</button>
        <p class="muted">{{ state.recoveryKind === 'unsent' ? 'The ask was not accepted. Your draft is retained.' : 'The ask was not retried. Recovery verifies the stored ask before adding its reference.' }}</p>
      </div>
      <div ref="feed" class="agent-feed" aria-label="Agent asks" tabindex="0" @scroll="trackFeed">
        <div ref="feedContent">
          <p v-if="state.loading && !state.loaded" class="muted" role="status">Loading…</p>
          <p v-else-if="state.loaded && !state.entries.length" class="muted">What are we getting into?</p>
          <button v-if="state.hasMore" class="load-more" :disabled="state.loading" @click="loadOlder">Load older asks</button>
          <template v-for="(entry, index) in state.entries" :key="entry.id">
            <h2 v-if="index === 0 || day(state.entries[index - 1]!) !== day(entry)" class="agent-day">{{ day(entry) }}</h2>
            <article class="agent-ask" :class="{ selected: state.selected === entry.id }" :data-agent-id="entry.id">
              <p class="agent-question"><span class="agent-byline"><time :datetime="new Date(entry.created).toISOString()">{{ new Date(entry.created).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) }}</time><strong>{{ userName }}</strong></span> <span>{{ ask(entry) }}</span></p>
              <p v-if="entry.error" class="muted" role="status">{{ entry.error }} <button class="text-button" @click="channel.preview(entry.id)">Retry</button></p>
              <div class="agent-ask-actions"><button class="text-button" :class="{ 'has-unread': entry.unread }" :title="entry.updated === undefined ? undefined : `Updated ${new Date(entry.updated).toLocaleString()}`" :aria-label="`Open thread: ${replies(entry)}${entry.unread ? ', unread replies' : ''}`" @click="channel.open(entry.id)"><span v-if="entry.unread" class="unread-reply" role="img" aria-label="Unread replies"></span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6 4V6a2 2 0 0 1 2-2Z" /></svg>{{ replies(entry) }}</button><span v-if="status(entry)" class="muted" role="status"><span v-if="status(entry) === 'Running'" class="session-indicator" aria-hidden="true"></span>{{ status(entry) }}</span></div>
            </article>
          </template>
        </div>
      </div>
      <div v-if="state.modelError" class="banner warning" role="alert"><span>{{ state.modelError }}</span><button :disabled="state.modelRestoring || state.modelSaving || state.root?.state.settingsPending || Boolean(state.root?.state.modelConfirmation)" @click="channel.retryModelPreference()">Retry</button><button v-if="!state.modelReady && !state.modelRestoring && state.root?.state.model && state.root.state.provider && !state.root.state.modelConfirmation" :disabled="state.root.state.connection !== 'ready' || state.root.state.settingsPending || state.root.state.settingsLoading" @click="state.root.chooseModel({ model: state.root.state.model, provider: state.root.state.provider })">Use {{ state.root.state.model }}</button></div>
      <ChatSurface v-if="state.root" :state="state.root.state" :chat="state.root" :mobile="mobile" :keyboard-visible="keyboardVisible" :disabled="state.busy || Boolean(state.recovery) || !state.loaded || !state.modelReady || state.modelRestoring" :lock-draft="state.busy || Boolean(state.recovery)" :slash-commands="false" composer-only input-id="agent-root" placeholder="Message Agent…" input-label="Message Agent" :submit="() => channel.launch()" @focus="emit('focus')" @blur="emit('blur')" />
    </section>
    <section v-if="state.selected" class="agent-thread" aria-label="Agent thread">
      <header v-if="!mobile" class="agent-thread-header"><button class="text-button" aria-label="Close thread" @click="channel.close()"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m14 5-7 7 7 7" /></svg>{{ mobile ? 'Agent' : 'Close' }}</button><div class="agent-thread-heading"><h2>Thread</h2><ThreadModel :model="selected?.state.selected === state.selected ? selected.state.model : undefined" :provider="selected?.state.provider" /></div><button :disabled="!selected || selected.state.connection !== 'ready'" class="text-button" @click="selected && emit('classic', { id: selected.state.selected, profile: selected.state.profile })">Open chat</button></header>
      <p v-if="threadLoading" class="muted agent-thread-loading" role="status">Opening thread…</p>
      <template v-else-if="selected">
        <div v-if="selected.state.error" class="banner warning" role="alert">{{ selected.state.error }}<button v-if="selected.state.connection === 'failed'" @click="selected.connect()">Reconnect</button></div>
        <div v-if="selected.state.uncertain" class="banner warning" role="alert">The last send may have reached Hermes. Check the chat before sending again.<button :disabled="selected.state.connection !== 'ready'" @click="selected.acknowledgeUncertain()">I’ve checked; keep editing</button></div>
        <ChatSurface :key="state.selected" :state="selected.state" :chat="selected" :mobile="mobile" :keyboard-visible="keyboardVisible" :unread-key="state.entries.find(entry => entry.id === state.selected)?.unreadKey" inline-reply input-id="agent-reply" placeholder="Reply in thread…" input-label="Reply in thread" @following="threadFollowing = $event" @focus="emit('focus')" @blur="emit('blur')" />
      </template>
    </section>
  </div>
</template>
