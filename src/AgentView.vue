<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ChatSurface from './ChatSurface.vue'
import ThreadModel from './ThreadModel.vue'
import ActionMenu from './ActionMenu.vue'
import { agentReplyCount } from './hermes/agent-channel'
import type { AgentChannel, AgentChannelState, AgentEntry } from './hermes/agent-channel'
import type { SessionRow } from './hermes/types'
const props = defineProps<{ channel: AgentChannel; state: AgentChannelState; mobile: boolean; keyboardVisible: boolean; active: boolean; status: (session: SessionRow) => string | undefined; saved?: (id: string) => boolean; metadataAvailable?: boolean }>()
const emit = defineEmits<{ classic: [session: SessionRow]; bookmark: [id: string]; focus: []; blur: [] }>()
const filter = ref('All')
const entries = computed(() => props.state.entries.filter(entry => filter.value === 'All' || (filter.value === 'Unread' ? entry.unread : props.saved?.(entry.id))))
const unreadCount = computed(() => props.state.entries.filter(entry => entry.unread).length)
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
let navigationRevision = 0
function invalidateNavigation() { navigationRevision++ }
watch(() => [props.active, props.mobile], invalidateNavigation, { flush: 'sync' })
function launch() {
  const revision = navigationRevision
  const openNewThread = props.mobile && props.active && !props.state.selected
  return props.channel.launch(id => {
    // Leaving and returning is still newer intent, even if the final view matches.
    if (openNewThread && revision === navigationRevision) void props.channel.open(id)
  })
}
const threadLoading = computed(() => !selected.value || selected.value.state.selected !== props.state.selected || !selected.value.state.messages.length && ['connecting', 'recovering', 'reconnecting'].includes(selected.value.state.connection))
const threadFollowing = ref(false)
const documentVisible = ref(document.visibilityState === 'visible')
function trackVisibility() { documentVisible.value = document.visibilityState === 'visible' }
watch(() => [props.active, documentVisible.value, threadFollowing.value, props.state.selected, selected.value?.state.connection, threadLoading.value], () => {
  props.channel.setReading(props.active && documentVisible.value && threadFollowing.value && !threadLoading.value ? props.state.selected : '')
}, { flush: 'post' })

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
function day(entry: AgentEntry) { return new Date(entry.created).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) }
watch(filter, async () => { await nextTick(); observe() })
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
onBeforeUnmount(() => { invalidateNavigation(); observer?.disconnect(); resizeObserver?.disconnect(); clearInterval(timer); document.removeEventListener('visibilitychange', trackVisibility); props.channel.setReading('') })
</script>
<template>
  <div class="agent-workspace" :class="{ 'agent-thread-open': state.selected }">
    <section class="agent-channel" aria-label="Agent channel">
      <header v-if="!mobile" class="inbox-heading"><slot name="heading"><h1>Agent</h1></slot></header>
      <nav class="inbox-filters" aria-label="Request filters"><button v-for="item in ['All', 'Unread', 'For later']" :key="item" :aria-pressed="filter === item" :disabled="item === 'For later' && metadataAvailable === false" @click="filter = item">{{ item }}<span v-if="item === 'Unread' && unreadCount">{{ unreadCount }}</span></button></nav>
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
          <p v-if="state.loaded && state.entries.length && !entries.length" class="muted">{{ filter === 'Unread' ? 'No unread requests.' : 'No requests saved for later.' }}</p>
          <template v-for="(entry, index) in entries" :key="entry.id">
            <h2 v-if="index === 0 || day(entries[index - 1]!) !== day(entry)" class="agent-day">{{ day(entry) }}</h2>
            <article class="agent-ask" :class="{ selected: state.selected === entry.id, unread: entry.unread }" :data-agent-id="entry.id">
              <button class="agent-question" :aria-label="`Open request: ${ask(entry)}`" @click="channel.open(entry.id)">{{ ask(entry) }}</button>
              <p v-if="entry.error" class="muted" role="status">{{ entry.error }} <button class="text-button" @click="channel.preview(entry.id)">Retry</button></p>
              <div class="agent-ask-actions"><button class="text-button" :class="{ 'has-unread': entry.unread }" :title="entry.updated === undefined ? undefined : `Updated ${new Date(entry.updated).toLocaleString()}`" :aria-label="`Open thread: ${replies(entry)}${entry.unread ? ', unread replies' : ''}`" @click="channel.open(entry.id)"><span v-if="entry.unread" class="unread-reply" role="img" aria-label="Unread replies"></span>{{ replies(entry) }}</button><time :datetime="new Date(entry.created).toISOString()">{{ new Date(entry.created).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) }}</time><span v-if="status(entry)" class="muted" role="status"><span v-if="status(entry) === 'Running'" class="session-indicator" aria-hidden="true"></span>{{ status(entry) }}</span><svg v-if="saved?.(entry.id)" class="saved-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-label="Saved for later"><path d="M7 3h10v18l-5-4-5 4Z" /></svg></div>
            </article>
          </template>
        </div>
      </div>
      <div v-if="state.modelError" class="banner warning" role="alert"><span>{{ state.modelError }}</span><button :disabled="state.modelRestoring || state.modelSaving || state.root?.state.settingsPending || Boolean(state.root?.state.modelConfirmation)" @click="channel.retryModelPreference()">Retry</button><button v-if="!state.modelReady && !state.modelRestoring && state.root?.state.model && state.root.state.provider && !state.root.state.modelConfirmation" :disabled="state.root.state.connection !== 'ready' || state.root.state.settingsPending || state.root.state.settingsLoading" @click="state.root.chooseModel({ model: state.root.state.model, provider: state.root.state.provider })">Use {{ state.root.state.model }}</button></div>
      <ChatSurface v-if="state.root" :state="state.root.state" :chat="state.root" :mobile="mobile" :keyboard-visible="keyboardVisible" :disabled="state.busy || Boolean(state.recovery) || !state.loaded || !state.modelReady || state.modelRestoring" :lock-draft="state.busy || Boolean(state.recovery)" :slash-commands="false" composer-only input-id="agent-root" placeholder="Ask Hermes…" input-label="Message Agent" :submit="launch" @focus="emit('focus')" @blur="emit('blur')" />
    </section>
    <section v-if="state.selected" class="agent-thread" aria-label="Agent thread">
      <header v-if="!mobile" class="agent-thread-header"><div class="agent-thread-heading"><h2>Thread</h2><ThreadModel :model="selected?.state.selected === state.selected ? selected.state.model : undefined" :provider="selected?.state.provider" /></div><ActionMenu :key="state.selected" label="Thread actions" :items="[
        { label: saved?.(state.selected) ? 'Remove from For later' : 'Save for later', disabled: metadataAvailable === false, action: () => emit('bookmark', state.selected) },

        { label: 'Open chat', disabled: !selected || selected.state.connection !== 'ready', action: () => { if (selected) emit('classic', { id: selected.state.selected, profile: selected.state.profile }) } },
        { label: 'Close thread', action: () => channel.close() },
      ]" /></header>
      <p v-if="threadLoading" class="muted agent-thread-loading" role="status">Opening thread…</p>
      <template v-else-if="selected">
        <div v-if="selected.state.error" class="banner warning" role="alert">{{ selected.state.error }}<button v-if="selected.state.connection === 'failed'" @click="selected.connect()">Reconnect</button></div>
        <div v-if="selected.state.uncertain" class="banner warning" role="alert">The last send may have reached Hermes. Check the chat before sending again.<button :disabled="selected.state.connection !== 'ready'" @click="selected.acknowledgeUncertain()">I’ve checked; keep editing</button></div>
        <ChatSurface :key="state.selected" :state="selected.state" :chat="selected" :mobile="mobile" :keyboard-visible="keyboardVisible" :unread-key="state.entries.find(entry => entry.id === state.selected)?.unreadKey" inline-reply input-id="agent-reply" placeholder="Reply in thread…" input-label="Reply in thread" @following="threadFollowing = $event" @focus="emit('focus')" @blur="emit('blur')" />
      </template>
    </section>
    <section v-else-if="!mobile" class="agent-thread-placeholder" aria-label="No thread selected">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><path d="M5 5h14v11H10l-5 4V5Z"/><path d="M9 9h6M9 12h4"/></svg>
      <p>Select a thread</p>
    </section>
  </div>
</template>
