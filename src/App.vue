<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, provide, reactive, ref, watch } from 'vue'
import { ChatClient, initialState } from './hermes/chat'
import ChatSurface from './ChatSurface.vue'
import AgentView from './AgentView.vue'
import ThreadModel from './ThreadModel.vue'
import WorkspaceHeading from './WorkspaceHeading.vue'
import ActionMenu from './ActionMenu.vue'
import { LocalWorkspaces, workspaceMetadata } from './local-workspaces'

import { AgentChannel, agentChannelState } from './hermes/agent-channel'
import NotificationToggle from './NotificationToggle.vue'
import { notificationState, ReplyNotifications } from './reply-notifications'
import { PushNotifications } from './push-notifications'
import ConversationPin from './ConversationPin.vue'
import ConversationIndicators from './ConversationIndicators.vue'
import { conversationKey, usePinnedConversations } from './pinned-conversations'
import { groupSessions } from './session-groups'
import ConversationSwitcher from './ConversationSwitcher.vue'
import ProviderQuota from './ProviderQuota.vue'
import CronView from './CronView.vue'
import ResultsView from './ResultsView.vue'
import type { CronJob } from './hermes/cron'
import SignInPage from './SignInPage.vue'
import type { SessionRow } from './hermes/types'
import { createDrawerGesture, edgeOpeningAllowed, edgeStartCancellationRequired } from './conversation-drawer'

const state = reactive(initialState())
const chat = new ChatClient(state)
const notificationSettings = reactive(notificationState())
const notifications = new ReplyNotifications(notificationSettings, () => state.endpoint || window.location.origin, session => {
  if (state.connection === 'ready') selectSession(session)
})
const pushNotifications = new PushNotifications(notificationSettings)
function toggleNotifications() {
  if (notificationSettings.pushEnabled || (!notificationSettings.enabled && notificationSettings.pushConfigured && notificationSettings.pushSupported)) void pushNotifications.toggle()
  else void notifications.toggle()
}
async function signOut() {
  closeSidebar()
  try {
    const response = await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin', redirect: 'manual' })
    if (!response.ok && response.type !== 'opaqueredirect' && response.status !== 303) throw new Error()
    chat.forgetLastChat()
    state.connection = 'closed'
    agentChannel.dispose(); chat.dispose(); notifications.clear()
    await pushNotifications.clearDevice()
    window.location.assign('/')
  } catch { notificationSettings.error = 'Could not sign out. Check your connection and try again.' }
}
watch(() => state.connection, value => {
  if (value === 'ready') void pushNotifications.refresh()
  if (value === 'expired') { notifications.clear(); void pushNotifications.clearDevice() }
})
chat.onReply = session => notifications.show(session)
const sidebarOpen = ref(false)
function workspaceURL() {
  const url = new URL(window.location.href)
  if (url.searchParams.get('view') === 'memory') {
    url.searchParams.set('view', url.searchParams.has('session') ? 'chat' : 'agent')
    window.history.replaceState(null, '', url.pathname + url.search + url.hash)
  }
  return url
}
function isAgentURL(url: URL) { return url.searchParams.get('view') === 'agent' || url.searchParams.get('view') !== 'chat' && !url.searchParams.has('session') }
// `chat` remains the native deep-link/recovery route, not a second destination.
const view = ref<'agent' | 'chat' | 'results' | 'cron' | 'settings'>(isAgentURL(workspaceURL()) ? 'agent' : 'chat')
const workspace = reactive(workspaceMetadata())
const localWorkspaces = new LocalWorkspaces(workspace)
const metadataScope = computed(() => JSON.stringify(state.connection === 'expired' || state.connection === 'closed' ? ['', '', ''] : [state.endpoint, state.principal, state.launchProfile]))
watch(metadataScope, value => {
  const [endpoint, principal, profile] = JSON.parse(value)
  localWorkspaces.scope(endpoint || '', principal || '', profile || '')
})
function chooseWorkspace(value: string) { selectView(value as typeof view.value) }
function newConversation() {
  if (view.value === 'agent') { agentChannel.close(); void nextTick(() => document.getElementById('agent-root')?.focus()) }
  else newChat()
}
function reloadWorkspaceMetadata(event: StorageEvent) { if (event.key === null || event.key.startsWith('agora.workspaces:')) localWorkspaces.reload() }
const agent = reactive(agentChannelState())
const selectedThreadState = computed(() => {
  const thread = agent.threads.get(agent.selected)?.state
  return thread?.selected === agent.selected ? thread : undefined
})
const agentUnread = computed(() => agent.entries.some(entry => entry.unread))
provide('agentUnread', agentUnread)
const agentChannel = new AgentChannel(agent)
const ordinaryFollowing = ref(true)
const documentVisible = ref(document.visibilityState === 'visible')
function trackDocumentVisibility() { documentVisible.value = document.visibilityState === 'visible' }

agentChannel.onChange = () => { void chat.refreshSessions() }
agentChannel.onReply = session => { if (view.value !== 'agent' || agent.selected !== session.id) notifications.show(session) }
watch(() => {
  if (view.value !== 'chat' || !state.selected) return ''
  const owners = new Set([...agent.threads.values(), agent.root, agent.recovery])
  const uncertain = [...owners].some(owner => owner && owner.state.selected === state.selected && owner.state.profile === state.profile && (owner.state.uncertain || owner.state.sending))
  return uncertain ? JSON.stringify([state.selected, state.profile]) : ''
}, uncertain => {
  if (uncertain) chat.quarantineUncertain()
}, { flush: 'sync' })
let agentScope = ''
function updateAgentURL(active: boolean, replace = false) {
  const url = new URL(window.location.href)
  if (active) { url.searchParams.set('view', 'agent'); if (agent.selected) url.searchParams.set('thread', agent.selected); else url.searchParams.delete('thread') }
  else { url.searchParams.set('view', 'chat'); url.searchParams.delete('thread') }
  if (url.href !== window.location.href) window.history[replace ? 'replaceState' : 'pushState'](null, '', url.pathname + url.search)
}
function restoreAgentURL() {
  const url = workspaceURL()
  if (agent.enabled && isAgentURL(url)) {
    view.value = 'agent'
    const id = url.searchParams.get('thread') || ''
    if (id) void agentChannel.open(id)
    else agentChannel.close()
  } else if (view.value === 'agent') { view.value = 'chat'; agentChannel.close() }
}
watch(() => [state.endpoint, state.principal, state.launchProfile, state.connection] as const, async ([endpoint, principal, profile, connection]) => {
  if (connection === 'expired' || connection === 'closed') { agentChannel.dispose(); agentScope = ''; if (view.value === 'agent') { view.value = 'chat'; updateAgentURL(false, true) }; return }
  if (connection !== 'ready') return
  const key = endpoint && principal && principal !== 'dashboard' && profile ? JSON.stringify([endpoint, principal, profile]) : ''
  if (!key) {
    agentChannel.scope(endpoint, principal, profile)
    agentScope = ''
    if (view.value === 'agent') { view.value = 'chat'; updateAgentURL(false, true) }
    return
  }
  if (key === agentScope) return
  agentChannel.scope(endpoint, principal, profile)
  agentScope = key
  await agentChannel.enable()
  if (agentScope === key && state.connection === 'ready') restoreAgentURL()
})
watch(() => agent.selected, () => { if (view.value === 'agent') updateAgentURL(true) })
watch(view, value => { if (agent.enabled) updateAgentURL(value === 'agent') })
window.addEventListener('popstate', restoreAgentURL)
const resultJobs = ref<CronJob[]>([])
const resultJob = ref('')
const requestedCronJob = ref('')
watch(view, value => { if (value !== 'cron') requestedCronJob.value = '' })
function manageResult(id: string) { requestedCronJob.value = id; view.value = 'cron'; sidebarOpen.value = false }
watch(() => state.profile, () => { resultJobs.value = []; resultJob.value = ''; requestedCronJob.value = '' })
const cronView = ref<InstanceType<typeof CronView>>()
const cronJobs = ref<CronJob[]>([])

const menuButton = ref<HTMLButtonElement>()
const closeMenuButton = ref<HTMLButtonElement>()
const composerPointer = window.matchMedia('(pointer: coarse)')
const dialog = ref<HTMLDialogElement>()
const switcher = ref<InstanceType<typeof ConversationSwitcher>>()
const switcherOpen = ref(false)
const switcherShortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K'
let previousSearch = ''
const dialogKind = ref<'rename' | 'delete'>('rename')
const newTitle = ref('')
const mutationPending = ref(false)

const searching = computed(() => Boolean(state.searchQuery.trim()))
const currentSession = computed(() => ({ id: state.selected, profile: state.profile || import.meta.env.VITE_HERMES_PROFILE || undefined }))
const pins = usePinnedConversations(computed(() => state.endpoint), computed(() => state.connection === 'ready'), computed(() => state.sessions), undefined, computed(() => state.profile || import.meta.env.VITE_HERMES_PROFILE || undefined), currentSession)
function confirmLegacyPinImport() {
  if (window.confirm('Import pending old pins again? This will pin those chats in Hermes, including any unpinned on another device.')) void pins.reimport()
}
const catalogSessions = computed(() => pins.ordered(chat.visibleSessions(), state.searchQuery).filter(session => session.source !== 'subagent'))
const visibleSessions = computed(() => catalogSessions.value.filter(session => !agentChannel.isMember(session)))
watch([() => agent.enabled, catalogSessions], ([enabled, sessions]) => {
  if (enabled) void agentChannel.syncMembership(sessions)
}, { immediate: true })
const sessionGroups = computed(() => {
  const pinned = visibleSessions.value.filter(pins.isPinned)
  const groups = groupSessions(visibleSessions.value.filter(session => !pins.isPinned(session)))
  return pinned.length ? [{ label: 'Pinned', sessions: pinned }, ...groups] : groups
})
const actionsDisabled = computed(() => state.connection !== 'ready' || state.actionPending || state.settingsPending || mutationPending.value)
const loginUrl = computed(() => `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`)
const checkingSession = computed(() => !state.identity && ['connecting', 'recovering', 'reconnecting'].includes(state.connection))
const showSignIn = computed(() => !state.identity && state.connection !== 'ready')

const mobileMedia = window.matchMedia('(max-width: 760px)')
const mobile = ref(mobileMedia.matches)
watch(() => [view.value, ordinaryFollowing.value, documentVisible.value, state.selected, state.connection, state.messages.at(-1)?.rowId, ...agent.entries.map(entry => `${entry.id}:${entry.latestReplyId}:${entry.unread}`)], () => {
  if (view.value === 'chat' && ordinaryFollowing.value && documentVisible.value) agentChannel.readConversation(chat)
}, { flush: 'post' })
const navigationSheet = ref<HTMLDialogElement>()
watch(view, closeSidebar)
const composerFocused = ref(false)
const keyboardVisible = ref(false)
let navigationFocus: HTMLElement | null = null

const drawerProgress = ref(1)
const drawerDragging = ref(false)
const otherModalOpen = ref(false)
const standalone = window.matchMedia('(display-mode: standalone)')
const installed = computed(() => standalone.matches || Boolean((navigator as Navigator & { standalone?: boolean }).standalone))
const edgeSupported = computed(() => edgeOpeningAllowed(navigator.userAgent, navigator.maxTouchPoints, installed.value))
const drawerEnabled = computed(() => mobile.value && !showSignIn.value && !checkingSession.value && !switcherOpen.value && !otherModalOpen.value)
const drawer = createDrawerGesture({
  cancelOpeningStart: () => edgeStartCancellationRequired(navigator.userAgent, navigator.maxTouchPoints, installed.value),
  enabled: () => drawerEnabled.value,
  open: () => sidebarOpen.value,
  width: () => navigationSheet.value?.querySelector<HTMLElement>('#mobile-navigation-content')?.getBoundingClientRect().width || Math.min(window.innerWidth * 0.82, 360),
  move: (progress, dragging) => { drawerProgress.value = progress; drawerDragging.value = dragging },
  reveal: () => { navigationFocus = menuButton.value || null; sidebarOpen.value = true },
  settle: open => { if (open) drawerProgress.value = 1; else closeSidebar() },
})
function startDrawer(event: TouchEvent, opening: boolean) {
  if (opening && !edgeSupported.value) return
  if (document.querySelector('dialog[open]:not(.conversation-drawer)')) return
  if (!opening && (event.target as Element)?.closest('input, textarea, select')) return
  drawer.start(event, opening)
}
watch(drawerEnabled, enabled => { if (!enabled) closeSidebar() })
function closeSidebar() {
  drawer.reset()
  drawerDragging.value = false
  drawerProgress.value = 1
  sidebarOpen.value = false
  if (navigationSheet.value?.open) navigationSheet.value.close()
}
function selectView(destination: typeof view.value) {
  view.value = destination
  if (destination === 'agent' && agent.selected && !agent.threads.has(agent.selected)) void agentChannel.open(agent.selected)
  if (agent.enabled) updateAgentURL(destination === 'agent')
  closeSidebar()
}
function newChat() {
  selectView('chat')
  void chat.newChat()
}
function openSidebar(event?: MouseEvent) {
  if (event?.currentTarget instanceof HTMLButtonElement) menuButton.value = event.currentTarget
  navigationFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  sidebarOpen.value = true
}
watch(sidebarOpen, async open => {
  if (open) {
    navigationSheet.value?.showModal()
    await nextTick()
    if (sidebarOpen.value) closeMenuButton.value?.focus()
  } else {
    if (navigationSheet.value?.open) navigationSheet.value.close()
    // A drawer destination can replace the thread's Back button with a hamburger.
    const target = navigationFocus?.isConnected ? navigationFocus : menuButton.value
    target?.focus()
    navigationFocus = null
  }
}, { flush: 'post' })
function changeMobile() { closeSidebar(); mobile.value = mobileMedia.matches }

async function openSwitcher() {
  if (showSignIn.value || checkingSession.value || dialog.value?.open) return
  if (switcherOpen.value) { switcher.value?.close(); return }
  const fromDrawer = sidebarOpen.value
  closeSidebar()
  previousSearch = state.searchQuery
  chat.searchConversations('')
  switcherOpen.value = true
  if (fromDrawer) {
    await nextTick()
    menuButton.value?.focus()
  }
  void switcher.value?.open()
}

function closeSwitcher() {
  switcherOpen.value = false
  chat.searchConversations(previousSearch)
}

function globalKey(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k' && !event.isComposing && !showSignIn.value && !checkingSession.value) {
    event.preventDefault()
    if (!event.repeat) openSwitcher()
  }
}

function selectSession(session: SessionRow) {
  const handoff = agentChannel.releaseForClassic(session.id)
  if (handoff) chat.quarantineUncertain(handoff.id, handoff.profile)
  view.value = 'chat'
  if (agent.enabled) updateAgentURL(false)
  closeSidebar()
  const profile = session.profile || import.meta.env.VITE_HERMES_PROFILE || undefined
  if (!handoff && !agentChannel.isMember(session) && state.selected === session.id && state.profile === profile && ['ready', 'recovering'].includes(state.connection)) return
  return chat.open(session.id, profile)
}

function showDialog(kind: 'rename' | 'delete') {
  closeSidebar()
  dialogKind.value = kind
  newTitle.value = state.title
  dialog.value?.showModal()
}

async function mutate() {
  mutationPending.value = true
  if (dialogKind.value === 'rename') await chat.rename(newTitle.value)
  else {
    const deleted = { ...currentSession.value }
    const endpoint = state.endpoint
    await chat.deleteSelected()
    if (state.endpoint === endpoint && state.selected !== deleted.id) pins.remove(deleted)
  }
  mutationPending.value = false
  dialog.value?.close()
}

watch(() => [state.endpoint, state.identity], () => notifications.clear())
watch(() => [state.endpoint, state.identity, state.profile], closeSidebar)
watch(showSignIn, value => {
  if (value) closeSidebar()
  if (value && switcherOpen.value) {
    switcher.value?.close()
    switcherOpen.value = false
    previousSearch = ''
    chat.searchConversations('')
  }
})
let releaseViewport = () => {}
let modalObserver: MutationObserver | undefined
onMounted(() => {
  modalObserver = new MutationObserver(() => {
    otherModalOpen.value = Boolean(document.querySelector('dialog[open]:not(.navigation-sheet)'))
  })
  modalObserver.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] })
  const viewport = window.visualViewport
  if (viewport) {
    const style = document.documentElement.style
    let unoccludedHeight = Math.max(window.innerHeight, viewport.height)
    let viewportWidth = window.innerWidth
    const fitViewport = () => {
      // Pinch zoom must pan the existing layout, not shrink/reposition the app.
      if (viewport.scale !== 1) return
      // Keep the pre-keyboard height: WebKit can shrink innerHeight as well.
      if (!composerFocused.value || window.innerWidth !== viewportWidth) {
        unoccludedHeight = Math.max(window.innerHeight, viewport.height)
        viewportWidth = window.innerWidth
      }
      style.setProperty('--app-height', `${viewport.height}px`)
      style.setProperty('--app-top', `${viewport.offsetTop}px`)
      keyboardVisible.value = composerPointer.matches && unoccludedHeight - viewport.height > 120
    }
    fitViewport()
    window.addEventListener('resize', fitViewport)
    viewport.addEventListener('resize', fitViewport)
    viewport.addEventListener('scroll', fitViewport)
    releaseViewport = () => {
      window.removeEventListener('resize', fitViewport)
      viewport.removeEventListener('resize', fitViewport)
      viewport.removeEventListener('scroll', fitViewport)
      style.removeProperty('--app-height')
      style.removeProperty('--app-top')
    }
  }
  if (view.value === 'agent' && new URLSearchParams(window.location.search).get('view') !== 'agent') updateAgentURL(true, true)
  void chat.start(new URLSearchParams(window.location.search).get('profile') || import.meta.env.VITE_HERMES_PROFILE, { restoreLastChat: view.value !== 'agent' })

  window.addEventListener('keydown', globalKey)
  window.addEventListener('storage', reloadWorkspaceMetadata)
  document.addEventListener('visibilitychange', trackDocumentVisibility)
  mobileMedia.addEventListener?.('change', changeMobile)
})
onBeforeUnmount(() => { document.removeEventListener('visibilitychange', trackDocumentVisibility); window.removeEventListener('storage', reloadWorkspaceMetadata); modalObserver?.disconnect(); drawer.dispose(); if (navigationSheet.value?.open) navigationSheet.value.close(); mobileMedia.removeEventListener?.('change', changeMobile); releaseViewport(); window.removeEventListener('keydown', globalKey); agentChannel.dispose(); window.removeEventListener('popstate', restoreAgentURL); pushNotifications.dispose(); notifications.dispose(); chat.dispose() })
</script>

<template>
  <main v-if="checkingSession" class="startup-page" aria-label="Loading chat">

    <p role="status"><span class="session-indicator" aria-hidden="true"></span>Loading…</p>
    <p v-if="state.error" class="startup-error" role="alert">{{ state.error }}</p>
  </main>
  <SignInPage v-else-if="showSignIn" :login-url="loginUrl" :connection="state.connection" :error="state.error" @retry="chat.connect()" />
  <div v-else class="shell">
    <div v-if="drawerEnabled && edgeSupported && (!sidebarOpen || drawerDragging)" class="conversation-edge" aria-hidden="true" @touchstart="startDrawer($event, true)"></div>
    <dialog ref="navigationSheet" class="navigation-sheet" :class="{ 'conversation-drawer': mobile, 'drawer-dragging': drawerDragging }" :style="mobile ? { '--drawer-progress': drawerProgress } : undefined" @touchstart.passive="startDrawer($event, false)" aria-label="Navigation" @cancel.prevent="closeSidebar" @close="closeSidebar" @click="($event.target === navigationSheet) && closeSidebar()"><div id="mobile-navigation-content"></div></dialog>
    <Teleport defer to="#mobile-navigation-content" :disabled="!mobile && view !== 'agent' && !sidebarOpen">
    <aside class="sidebar" :class="{ open: sidebarOpen }" :aria-label="mobile ? 'Application navigation' : view === 'chat' ? 'Projects' : view === 'results' ? 'Results navigation' : 'Workspace navigation'">
      <header v-if="!mobile && view !== 'agent'" class="inbox-heading"><WorkspaceHeading :value="view" :agent="agent.enabled" :search-open="switcherOpen" :actions="view === 'chat'" @select="chooseWorkspace" @search="openSwitcher" @new="newConversation" /><button v-if="view === 'cron'" class="text-button" :disabled="!cronView?.ready || cronView?.busy" aria-label="New cron job" @click="cronView?.newJob()">+</button></header>
      <div v-if="mobile" class="sidebar-heading">
        <h2>Navigation</h2>
        <button class="sidebar-search text-button" aria-label="Search projects" aria-haspopup="dialog" :aria-expanded="switcherOpen" aria-keyshortcuts="Meta+K Control+K" :title="`Search projects (${switcherShortcut})`" @click="openSwitcher"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="10" cy="10" r="6" /><path d="m15 15 5 5" /></svg></button>
        <button ref="closeMenuButton" class="mobile-close text-button" aria-label="Close navigation" @click="closeSidebar()">×</button>

      </div>

      <button v-if="mobile && agent.enabled" class="session agent-destination" :class="{ selected: view === 'agent' }" :aria-current="view === 'agent' ? 'page' : undefined" :aria-describedby="agentUnread ? 'agent-unread-status' : undefined" aria-label="Agent" @click="selectView('agent')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="7" width="16" height="13" rx="4" /><path d="M12 3v4M8 16h8" /><circle cx="8" cy="12" r=".8" /><circle cx="16" cy="12" r=".8" /></svg><span class="session-title">Agent</span><template v-if="agentUnread"><span class="unread-reply" aria-hidden="true"></span><span id="agent-unread-status" class="sr-only">Unread Agent replies</span></template><svg class="agent-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg></button>
      <nav v-if="mobile" class="drawer-destinations" aria-label="Workspaces">
        <button :class="{ active: view === 'chat' }" :aria-current="view === 'chat' ? 'page' : undefined" aria-label="Projects" @click="selectView('chat')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-6 4V6a2 2 0 0 1 2-2Z" /></svg><span>Projects</span></button>
        <button aria-label="New project" @click="newChat()" :disabled="actionsDisabled"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg><span>New project</span></button>
        <button :class="{ active: view === 'results' }" :aria-current="view === 'results' ? 'page' : undefined" aria-label="Results" @click="selectView('results')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 8h8M8 12h8M8 16h5" /></svg><span>Results</span></button>

        <button :class="{ active: view === 'cron' }" :aria-current="view === 'cron' ? 'page' : undefined" aria-label="Jobs" @click="selectView('cron')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 6v6l4 2" /></svg><span>Jobs</span></button>
      </nav>

      <div class="sidebar-catalog">

      <nav v-if="view === 'results'" class="session-list" aria-label="Result jobs"><button class="session" :class="{ selected: !resultJob }" :aria-current="!resultJob ? 'page' : undefined" @click="resultJob = ''; closeSidebar()"><span class="session-title">All results</span></button><h2 class="session-group-heading">Jobs</h2><button v-for="job in resultJobs" :key="job.id" class="session" :class="{ selected: resultJob === job.id }" :aria-current="resultJob === job.id ? 'page' : undefined" @click="resultJob = job.id; closeSidebar()"><span class="session-title">{{ job.name || job.id }}</span></button></nav>
      <nav v-else-if="view === 'cron'" class="session-list" aria-label="Scheduled jobs"><button v-for="job in cronJobs" :key="job.id" class="session" :class="{ selected: cronView?.selected === job.id }" :aria-current="cronView?.selected === job.id ? 'page' : undefined" :disabled="cronView?.busy" @click="cronView?.select(job.id); closeSidebar()"><span class="session-heading"><span class="session-title">{{ job.name || job.id }}</span><svg v-if="job.enabled === false || job.state === 'paused'" class="cron-paused" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" role="img" aria-label="Paused"><path d="M8 5v14M16 5v14" /></svg></span><span v-if="mobile && job.schedule_display" class="job-selector-meta">{{ job.schedule_display }}</span></button></nav>
      <button v-if="mobile && view === 'cron'" class="sheet-new-job" :disabled="!cronView?.ready || cronView?.busy" @click="cronView?.newJob(); closeSidebar()"><span aria-hidden="true">+</span> New job</button>

      <nav v-if="mobile || view === 'chat' || view === 'agent'" class="session-list" aria-label="Session history">
        <template v-if="searching">
          <p v-if="state.searchLoading" class="muted" role="status">Searching…</p>
          <div v-else-if="state.searchError" class="list-error" role="alert"><p>{{ state.searchError }}</p><button @click="chat.searchConversations(state.searchQuery)">Try again</button></div>
          <p v-else-if="!visibleSessions.length" class="muted" role="status">No matching projects.</p>
        </template>
        <template v-else>
          <p v-if="state.listLoading && !state.sessions.length" class="muted">Loading projects…</p>
          <div v-if="state.listError" class="list-error" role="alert"><p>{{ state.listError }}</p><button @click="chat.refreshSessions()">Try again</button></div>
          <p v-else-if="!state.listLoading && !visibleSessions.length" class="muted">Your projects will appear here.</p>
        </template>
        <p v-if="agent.enabled && agent.membershipError" class="muted" role="alert">{{ agent.membershipError }} <button class="text-button" :disabled="state.connection !== 'ready'" @click="agentChannel.syncMembership(catalogSessions)">Retry</button></p>
        <p v-if="pins.pendingCount.value && !pins.error.value" class="muted" role="status">{{ pins.pendingCount.value }} old {{ pins.pendingCount.value === 1 ? 'pin' : 'pins' }} waiting to sync. <button v-if="!pins.pins.value.some(pins.isBusy)" class="text-button" :disabled="state.connection !== 'ready'" @click="pins.retry()">Retry pins</button></p>
        <p v-if="pins.error.value" class="muted" role="alert">{{ pins.error.value }} <button class="text-button" :disabled="state.connection !== 'ready'" @click="pins.retry()">Retry pins</button></p>
        <button v-if="pins.uncertainCount.value" class="text-button" :disabled="state.connection !== 'ready' || pins.pins.value.some(pins.isBusy)" @click="confirmLegacyPinImport">Import old pins</button>
        <section v-for="group in sessionGroups" :key="group.label" class="session-group" :aria-label="group.label">
          <h2 class="session-group-heading">{{ group.label }}</h2>
          <div v-for="session in group.sessions" :key="conversationKey(session)" class="session-row"><button class="session" :class="{ selected: view === 'chat' && conversationKey(session) === conversationKey(currentSession) }" :aria-current="view === 'chat' && conversationKey(session) === conversationKey(currentSession) ? 'page' : undefined" :disabled="['connecting', 'reconnecting', 'expired', 'closed'].includes(state.connection)" @click="selectSession(session)">
            <span class="session-heading">
              <span class="session-title">{{ session.title || 'Untitled project' }}</span>
              <ConversationIndicators :status="chat.sessionStatus(session)" :process-count="chat.sessionProcessCount(session)" :unread="chat.hasUnreadReply(session)" />
            </span>
          </button><ConversationPin :pinned="pins.isPinned(session)" :disabled="state.connection !== 'ready' || pins.isBusy(session)" :pending="pins.isBusy(session)" @toggle="pins.toggle(session)" /></div>
        </section>
        <button v-if="!searching && state.sessionsOffset < state.total" class="load-more" :disabled="state.listMoreLoading" @click="chat.refreshSessions(true)">{{ state.listMoreLoading ? 'Loading…' : 'Load more projects' }}</button>
        <p v-if="searching && state.searchResults.length === 100" class="search-limit">Showing up to 100 matches. Refine your search for more.</p>
      </nav>
      </div>
      <footer v-if="mobile" class="drawer-footer">
        <button class="drawer-settings" :class="{ active: view === 'settings' }" :aria-current="view === 'settings' ? 'page' : undefined" aria-label="Settings" @click="selectView('settings')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m9 3-1 3-3 1-2 4 2 2v4l4 2 3-1 3 1 4-2v-4l2-2-2-4-3-1-1-3Z"/><circle cx="12" cy="12" r="3"/></svg><span>Settings</span></button>
        <div class="drawer-account"><span>{{ state.identity || 'Hermes connection' }}</span><button v-if="state.identity" class="text-button" @click="signOut">Sign out</button></div>
      </footer>
    </aside>
    </Teleport>

    <main :inert="sidebarOpen" :class="{ 'agent-main': view === 'agent' }">
      <header v-if="view !== 'agent' || mobile" class="conversation-header">
        <button v-if="mobile && !(view === 'agent' && agent.selected)" ref="menuButton" class="text-button navigation-button mobile-menu" aria-label="Open navigation" aria-haspopup="dialog" :aria-expanded="sidebarOpen" @click="openSidebar"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M4 6h16M4 12h12M4 18h16" /></svg><span v-if="agentUnread" class="unread-reply navigation-unread" aria-hidden="true"></span><span v-if="agentUnread" class="sr-only">Unread Agent replies</span></button>

        <button v-if="mobile && view === 'agent' && agent.selected" ref="menuButton" class="mobile-menu" aria-label="Back to Agent" @click="agentChannel.close()"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m14 5-7 7 7 7" /></svg></button>
        <div v-if="view === 'chat' || view === 'agent' && agent.selected" class="conversation-heading"><h1>{{ view === 'agent' ? 'Thread' : state.title === 'New chat' ? 'New project' : state.title }}</h1><ThreadModel v-if="mobile && view === 'agent' && agent.selected" :model="selectedThreadState?.model" :provider="selectedThreadState?.provider" /></div>
        <h1 v-if="mobile && view === 'agent' && !agent.selected">Agent</h1>
        <h1 v-if="!['chat', 'agent'].includes(view)">{{ view === 'cron' ? 'Jobs' : view === 'results' ? 'Results' : 'Settings' }}</h1>
        <ActionMenu v-if="mobile && view === 'agent' && agent.selected" :key="agent.selected" label="Thread actions" :items="[
          { label: localWorkspaces.saved({ id: agent.selected, profile: state.launchProfile || '' }) ? 'Remove from For later' : 'Save for later', disabled: !workspace.available, action: () => localWorkspaces.bookmark({ id: agent.selected, profile: state.launchProfile || '' }) },

          { label: 'Open chat', action: () => selectSession({ id: agent.selected, profile: state.launchProfile }) },
        ]" />
        <ActionMenu v-if="state.selected && view === 'chat'" :key="conversationKey(currentSession)" label="Project actions" :items="[
          { label: pins.isPinned(currentSession) ? 'Unpin project' : 'Pin project', disabled: state.connection !== 'ready' || pins.isBusy(currentSession), action: () => { void pins.toggle(currentSession) } },
          { label: 'Rename project', disabled: actionsDisabled, action: () => showDialog('rename') },
          { label: 'Delete project', disabled: actionsDisabled || state.running || state.sending, action: () => showDialog('delete') },
        ]" />
      </header>

      <div v-if="state.error" class="banner warning" role="alert"><span>{{ state.error }}</span><button v-if="state.connection === 'failed'" @click="chat.connect()">Retry connection</button><button v-else class="text-button" aria-label="Dismiss error" @click="state.error = ''">×</button></div>
      <div v-if="state.uncertain" class="banner warning" role="alert"><div>The last send may have reached Hermes. Check the recovered chat before sending again. Your draft is retained.</div><button :disabled="state.connection !== 'ready'" @click="chat.acknowledgeUncertain()">I’ve checked; keep editing</button></div>

      <section v-if="view === 'settings'" class="settings-view" aria-label="App settings">
        <div class="settings-content">
          <h2>This device</h2>
          <div class="settings-card"><NotificationToggle :state="notificationSettings" @toggle="toggleNotifications" /></div>
          <h2>Usage</h2>
          <div class="settings-card"><ProviderQuota :providers="state.modelProviders" :current-provider="state.provider" :profile="state.profile" :connected="state.connection === 'ready'" :load="(provider, profile) => chat.providerQuota(provider, profile)" /></div>
          <h2>Account</h2>
          <div class="settings-card account-identity"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="12" cy="7" r="4"/><path d="M4 22v-3a8 8 0 0 1 16 0v3Z"/></svg><div><strong>{{ state.identity || 'Hermes connection' }}</strong><p>{{ state.identity ? 'Signed in through Hermes' : state.connection === 'ready' ? 'Connected to Hermes' : 'Reconnecting to Hermes' }}</p></div></div>
          <button v-if="state.identity" class="settings-card settings-signout" @click="signOut"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4H4v16h5M14 8l4 4-4 4M8 12h10" /></svg> Sign out<span class="more-chevron" aria-hidden="true">›</span></button>
        </div>
      </section>
      <CronView ref="cronView" v-show="view === 'cron'" :active="view === 'cron'" :connected="state.connection === 'ready'" :profile="state.profile" :requested-job="requestedCronJob" @jobs="cronJobs = $event" />
      <ResultsView v-show="view === 'results'" :active="view === 'results'" :connected="state.connection === 'ready'" :profile="state.profile" :job-id="resultJob" @jobs="resultJobs = $event; if (resultJob && !$event.some(job => job.id === resultJob)) resultJob = ''" @manage="manageResult" />

      <p v-if="workspace.error" class="banner warning" role="status">{{ workspace.error }}</p>
      <AgentView v-if="agent.enabled" v-show="view === 'agent'" :channel="agentChannel" :state="agent" :mobile="mobile" :keyboard-visible="keyboardVisible" :active="view === 'agent'" :metadata-available="workspace.available" :saved="id => localWorkspaces.saved({ id, profile: state.launchProfile || '' })" :status="session => chat.sessionStatus({ ...session, profile: state.launchProfile })" @bookmark="localWorkspaces.bookmark({ id: $event, profile: state.launchProfile || '' })" @classic="selectSession" @focus="composerFocused = true" @blur="composerFocused = false"><template #heading><WorkspaceHeading value="agent" :agent="agent.enabled" :search-open="switcherOpen" @select="chooseWorkspace" @search="openSwitcher" @new="newConversation" /></template></AgentView>
      <ChatSurface v-show="view === 'chat'" :state="state" :chat="chat" :mobile="mobile" :keyboard-visible="keyboardVisible" :disabled="mutationPending" @following="ordinaryFollowing = $event" @focus="composerFocused = true" @blur="composerFocused = false" />
    </main>

    <ConversationSwitcher ref="switcher" :sessions="visibleSessions" :session-status="session => chat.sessionStatus(session)" :process-count="session => chat.sessionProcessCount(session)" :has-unread="session => chat.hasUnreadReply(session)" :is-pinned="pins.isPinned" :query="state.searchQuery" :loading="searching ? state.searchLoading : state.listLoading && state.sessionsOffset === 0" :error="state.searchError || state.listError" :selected="state.selected" :limited="searching && state.searchResults.length >= 100" :has-more="state.sessionsOffset < state.total" :more-loading="state.listMoreLoading" @search="chat.searchConversations($event)" @select="selectSession" @close="closeSwitcher" @retry="searching ? chat.searchConversations(state.searchQuery) : chat.refreshSessions()" @more="chat.refreshSessions(true)" />

    <dialog ref="dialog" @cancel="mutationPending && $event.preventDefault()">
      <form @submit.prevent="mutate">
        <h2>{{ dialogKind === 'rename' ? 'Rename project' : 'Delete project?' }}</h2>
        <label v-if="dialogKind === 'rename'">Title<input v-model="newTitle" autofocus required :disabled="mutationPending" /></label>
        <p v-else>“{{ state.title }}” will be deleted from Hermes. This cannot be undone.</p>
        <div class="button-row"><button type="button" :disabled="mutationPending" @click="dialog?.close()">Cancel</button><button :class="dialogKind === 'delete' ? 'danger' : 'primary'" :disabled="mutationPending" type="submit">{{ mutationPending ? 'Saving…' : dialogKind === 'rename' ? 'Save title' : 'Delete project' }}</button></div>
      </form>
    </dialog>
  </div>
</template>
