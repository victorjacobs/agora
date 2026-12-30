import { isPdfAttachment, type ImageAttachment } from './attachments'
import { fileReference } from './media'
import { LastChat } from './last-chat'
import { reconcileProcesses, processOutputLimit, type ChatProcess } from './processes'
import { appendReasoning, excludeReplyFromReasoning, finishReasoning, restoreReasoning } from './reasoning'
import { compressionStatus } from './compression'
import { approvalChoices, eventApproval } from './approvals'
import { commandCatalog, executeCommand, slashCommand } from './commands'
import { providerQuota } from './quota'
import { modelSwitchValue, reasoningEfforts, type ModelChoice, type ModelChangeResult, type ModelInventory, type ModelProvider, type SessionModelInfo } from './settings'
import { anchorFinishedTasks, reconcileTasks, taskEvent, taskRunning, type BackgroundTask, type SubagentRoster } from './tasks'
import { HermesApi, HttpError } from './api'
import { ConnectionLost, Gateway } from './gateway'
import { historyMessages, mergeHistory, restoreInflight } from './transcript'
import { historyWindow, retainHistory, type HistoryWindow } from './history-window'
import type { ActiveSession, Approval, Connection, GatewayEvent, HistoryPage, Message, ServerRequest, SessionRow, Snapshot } from './types'

export function initialState() {
  return {
    connection: 'connecting' as Connection,
    authRequired: false,
    bridgeMode: false,
    endpoint: '',
    identity: '',
    principal: '',
    launchProfile: '',
    submission: 'none' as 'none' | 'accepted' | 'unknown' | 'rejected',
    error: '',
    listError: '',
    searchQuery: '',
    searchResults: [] as SessionRow[],
    searchLoading: false,
    searchError: '',
    sessions: [] as SessionRow[],
    activeSessions: [] as Array<ActiveSession & { profile?: string }>,
    unreadReplies: [] as Array<{ id: string; profile?: string }>,
    tasks: [] as BackgroundTask[],
    tasksBySession: new Map<string, BackgroundTask[]>(),
    taskError: '',
    processes: [] as ChatProcess[],
    processesBySession: new Map<string, ChatProcess[]>(),
    processError: '',
    processErrorsBySession: new Map<string, string>(),
    processStops: new Set<string>(),
    total: 0,
    sessionsOffset: 0,
    listLoading: false,
    listMoreLoading: false,
    selected: '',
    runtime: '',
    profile: undefined as string | undefined,
    model: '',
    provider: '',
    reasoning: '',
    reasoningWire: '',
    modelProviders: [] as ModelProvider[],
    settingsLoading: false,
    settingsPending: false,
    settingsError: '',
    settingsNotice: '',
    modelConfirmation: undefined as (ModelChoice & { message: string }) | undefined,
    title: 'New chat',
    messages: [] as Message[],
    historyOffset: 0,
    hasOlder: false,
    olderLoading: false,
    draft: '',
    images: [] as ImageAttachment[],
    readingImages: false,
    running: false,
    sending: false,
    actionPending: false,
    uncertain: false,
    activity: '',
    compressing: false,
    compressionDetail: '',
    approvals: [] as Approval[],
    requests: [] as ServerRequest[],
  }
}

export type ChatState = ReturnType<typeof initialState>

export interface ChatLocation {
  origin: string
  selected(): string
  select(id: string): void
}

export interface ChatScope { endpoint: string; principal: string; profile: string }

export class ChatClient {
  private isolatedScope?: Readonly<ChatScope>
  private lastChat = new LastChat()
  private restorePending = true
  private settingsMutation = false
  private settingsRevision = 0
  onReply: (session: SessionRow) => void = () => {}
  onSessionPrepared: () => void | Promise<void> = () => {}
  onModelRequested: (choice: ModelChoice) => void = () => {}
  onModelApplied: (choice: ModelChoice) => void | Promise<void> = () => {}
  onModelCancelled: () => void = () => {}
  private settingsReadGeneration = 0
  private sessionModelKnown = false
  private selectionGeneration = 0
  private connectionGeneration = 0
  private searchTimer?: ReturnType<typeof setTimeout>
  private searchGeneration = 0
  private listRequest?: { current: () => boolean; scopeCurrent: () => boolean; finished: Promise<void>; finish: () => void }
  private retryTimer?: ReturnType<typeof setTimeout>
  private activeTimer?: ReturnType<typeof setInterval>
  private activeRequestGeneration?: number
  private activeRevision = 0
  private runtimeSessions = new Map<string, { id: string; profile?: string }>()
  private replySequences = new Map<string, number>()
  private promptSyncRevision = 0
  private taskRevision = 0
  private taskRequest?: object
  private taskRosterObservation?: { selection: number; connection: number }
  private processRequests = new Map<string, object>()
  private processStopRequests = new Map<string, object>()
  private processRevisions = new Map<string, Map<string, number>>()
  private processResults = new Map<string, Array<{ message: Message; after?: Message }>>()
  private processVerified = new Set<string>()
  private get taskCache() { return this.state.tasksBySession }
  private attempts = 0
  private stopped = false
  private recovering = false
  private buffered: GatewayEvent[] = []
  private bufferedRequests: ServerRequest[] = []
  private sequence = new Map<string, number>()
  private drafts = new Map<string, string>()
  private imageDrafts = new Map<string, ImageAttachment[]>()
  private reasoningCache = new Map<string, Message[]>()
  private commandOutputs = new Map<string, Array<{ message: Message; after?: Message }>>()
  private uncertain = new Set<string>()
  private configuredProfile?: string
  private loadedHistory?: { scope: string; window: HistoryWindow }

  private historyScope(id = this.state.selected, profile = this.state.profile) {
    return JSON.stringify([this.state.endpoint, this.state.principal, this.state.launchProfile, id, profile])
  }

  constructor(
    public state: ChatState,
    private api = new HermesApi(),
    private gateway = new Gateway(),
    private location: ChatLocation = {
      origin: window.location.origin,
      selected: () => new URLSearchParams(window.location.search).get('session') || '',
      select: id => {
        const url = new URL(window.location.href)
        if (id) url.searchParams.set('session', id)
        else url.searchParams.delete('session')
        window.history.replaceState(null, '', url.pathname + url.search)
      },
    },
    private options: { isolated?: boolean; expectedScope?: ChatScope; detailsActive?: () => boolean } = {},
  ) {
    this.restorePending = !options.isolated
    if (options.isolated && options.expectedScope) this.isolatedScope = Object.freeze({ ...options.expectedScope })
    this.gateway.onEvent = event => this.receiveEvent(event)
    this.gateway.onRequest = request => {
      if (this.recovering) this.bufferedRequests.push(request)
      else if (this.matchesRequest(request)) this.addRequest(request)
    }
    this.gateway.onDisconnect = code => {
      if (this.stopped) return
      this.invalidateProcesses()
      clearInterval(this.activeTimer)
      finishReasoning(this.state.messages)
      this.clearCompression()
      this.connectionGeneration++
      this.resetListRequest()
      this.selectionGeneration++
      this.recovering = false
      if (code === 1008 || code === 4401) {
        void this.checkRejectedSocket()
      } else if (code === 1002) {
        this.state.connection = 'failed'
        this.state.error = 'Hermes sent an incompatible gateway frame. Check the supported revision.'
      } else this.scheduleReconnect()
    }
  }

  private scopeUsable(profile = this.state.profile) {
    if (!this.options.isolated) return true
    const scope = this.isolatedScope
    return !this.stopped && Boolean(scope && scope.endpoint === this.state.endpoint && scope.principal === this.state.principal && scope.profile === profile && scope.profile === this.state.launchProfile)
  }

  private rejectChangedScope() {
    this.dispose()
    this.state.connection = 'expired'
    this.state.error = 'Your Hermes scope changed. Reopen Agent view in the current account.'
    this.state.messages = []; this.state.requests = []; this.state.approvals = []
    this.state.tasks = []; this.state.processes = []; this.state.images = []; this.state.draft = ''
    this.state.runtime = ''; this.state.selected = ''
  }

  async start(profile?: string, options: { restoreLastChat?: boolean } = {}) {
    this.restorePending &&= options.restoreLastChat !== false
    this.configuredProfile = profile || undefined
    this.state.profile = this.configuredProfile
    this.state.selected = this.location.selected()
    if (!this.stopped) await this.connect()
  }

  forgetLastChat() {
    this.restorePending = false
    this.selectionGeneration++
    this.lastChat.forget()
  }

  dispose() {
    this.clearCompression()
    this.stopped = true
    this.connectionGeneration++
    this.resetListRequest()
    this.selectionGeneration++
    clearTimeout(this.retryTimer)
    clearTimeout(this.searchTimer)
    this.searchGeneration++
    clearInterval(this.activeTimer)
    this.gateway.close()
  }

  async connect() {
    if (this.stopped) return
    this.clearCompression()
    clearTimeout(this.retryTimer)
    clearInterval(this.activeTimer)
    const connectionGeneration = ++this.connectionGeneration
    this.resetListRequest()
    this.processRequests.clear()
    this.processVerified.clear()
    this.selectionGeneration++
    this.recovering = false
    this.state.connection = this.attempts ? 'reconnecting' : 'connecting'
    this.state.error = ''
    const selection = this.selectionGeneration

    try {
      let resolvedEndpoint = this.state.endpoint
      if (!this.state.endpoint || this.options.isolated) {
        if (this.options.isolated) resolvedEndpoint = ''
        try {
          const configuration = await this.api.request<{ mode?: string; endpoint?: string }>('/api/agora/connection')
          if (connectionGeneration !== this.connectionGeneration || this.stopped) return
          this.state.bridgeMode = configuration.mode === 'local' || configuration.mode === 'hosted'
          resolvedEndpoint = configuration.endpoint || (this.state.bridgeMode ? '' : this.location.origin)
          if (!this.options.isolated) this.state.endpoint = resolvedEndpoint
        } catch (error) {
          if (connectionGeneration !== this.connectionGeneration || this.stopped) return
          // Only a missing bridge route confirms a direct same-origin installation.
          if (error instanceof HttpError && error.status === 404) resolvedEndpoint = this.location.origin
          if (!this.options.isolated) this.state.endpoint = resolvedEndpoint
        }
      }
      const status = await this.api.request<{ auth_required: boolean }>('/api/status')
      if (connectionGeneration !== this.connectionGeneration) return
      this.state.authRequired = status.auth_required
      let ticket: string | undefined
      let principal = 'dashboard'
      if (status.auth_required) {
        const identity = await this.api.request<{ display_name?: string; email?: string; user_id?: string; provider?: string; org_id?: string }>('/api/auth/me')
        if (connectionGeneration !== this.connectionGeneration || this.stopped) return
        principal = typeof identity.user_id === 'string' && identity.user_id && typeof identity.provider === 'string' && identity.provider
          ? JSON.stringify([identity.provider, identity.user_id, typeof identity.org_id === 'string' ? identity.org_id : '']) : ''
        this.state.identity = identity.display_name || identity.email || 'Signed in'
        if (!this.state.bridgeMode) ticket = (await this.api.request<{ ticket: string }>('/api/auth/ws-ticket', { method: 'POST' })).ticket
      } else this.state.identity = 'Hermes dashboard'
      if (connectionGeneration !== this.connectionGeneration) return
      let launchProfile = this.configuredProfile || ''
      this.lastChat.scope(this.options.isolated ? '' : this.state.endpoint, launchProfile, principal)
      if (!launchProfile && this.state.endpoint && principal) {
        try {
          const active = await this.api.request<{ current?: string }>('/api/profiles/active')
          if (typeof active.current === 'string') launchProfile = active.current
        } catch (error) {
          if (error instanceof HttpError && error.status === 401) throw error
        }
      }
      if (connectionGeneration !== this.connectionGeneration || this.stopped) return
      this.lastChat.scope(this.options.isolated ? '' : this.state.endpoint, launchProfile, principal)

      if (this.options.isolated) {
        if (!resolvedEndpoint || !principal || !launchProfile) throw new Error('Agent scope could not be verified. Reconnect before using this chat.')
        const verified = { endpoint: resolvedEndpoint, principal, profile: launchProfile }
        if (this.isolatedScope && (this.isolatedScope.endpoint !== resolvedEndpoint || this.isolatedScope.principal !== principal || this.isolatedScope.profile !== launchProfile)) { this.rejectChangedScope(); return }
        this.isolatedScope ||= Object.freeze(verified)
      }
      this.state.endpoint = resolvedEndpoint
      this.state.principal = principal
      this.state.launchProfile = launchProfile
      const url = new URL('/api/ws', this.location.origin)
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
      await this.gateway.connect(url.href, ticket)
      if (connectionGeneration !== this.connectionGeneration) return
      await this.gateway.request('client.capabilities', { server_requests: true })
      this.sequence.clear()
      this.replySequences.clear()
      this.state.connection = 'recovering'
      await this.refreshSessions()
      if (connectionGeneration !== this.connectionGeneration) return
      if (selection !== this.selectionGeneration) return
      if (this.state.selected) await this.open(this.state.selected, this.state.profile)
      else {
        if (this.restorePending) await this.restoreLastChat(selection, connectionGeneration)
        if (connectionGeneration !== this.connectionGeneration) return
        if (selection === this.selectionGeneration) {
          this.state.connection = 'ready'; this.state.activity = ''; void this.refreshSettings()
        }
      }
      if (connectionGeneration !== this.connectionGeneration || this.state.connection !== 'ready') return
      this.activeTimer = setInterval(() => {
        void this.refreshActiveSessions()
        if (!this.options.isolated || this.options.detailsActive?.()) { void this.refreshTasks(); void this.refreshProcesses() }
      }, 5000)
      this.attempts = 0
      if (this.state.searchQuery.trim()) this.searchConversations(this.state.searchQuery)
    } catch (error) {
      if (connectionGeneration !== this.connectionGeneration || this.stopped) return
      if (this.handleAuth(error)) return
      if (error instanceof HttpError || !(error instanceof ConnectionLost || error instanceof TypeError)) {
        this.state.connection = 'failed'
        this.state.error = errorMessage(error)
      } else this.scheduleReconnect(error)
    }
  }

  private async restoreLastChat(selection: number, connection: number) {
    const saved = this.lastChat.read()
    if (!saved) return
    this.state.connection = 'ready'
    try {
      await this.api.session(saved.id, saved.profile)
      if (this.stopped || selection !== this.selectionGeneration || connection !== this.connectionGeneration) return
      selection++
      await this.open(saved.id, saved.profile, true)
    } catch (error) {
      if (this.stopped || selection !== this.selectionGeneration || connection !== this.connectionGeneration) return
      if (this.handleAuth(error)) return
      Object.assign(this.state, {
        selected: '', runtime: '', title: 'New chat', messages: [], tasks: [], taskError: '',
        processes: [], processError: '', approvals: [], requests: [], running: false,
        activity: '', hasOlder: false, profile: this.configuredProfile, connection: 'ready',
      })
      this.location.select('')
      this.restorePending = true
      if (error instanceof HttpError && error.status === 404) {
        this.restorePending = false
        this.lastChat.write()
      } else this.state.error = 'Could not reopen the last chat. Select a chat or reconnect to retry.'
    }
  }

  private async checkRejectedSocket() {
    this.state.connection = 'failed'
    this.state.error = 'Hermes rejected the WebSocket. Check its Origin/Host policy and proxy configuration.'
    if (this.state.authRequired) {
      try { await this.api.request('/api/auth/me') }
      catch (error) { this.handleAuth(error) }
    }
  }

  private scheduleReconnect(error?: unknown) {
    if (this.stopped) return
    this.clearCompression()
    this.state.connection = 'reconnecting'
    if (error) this.state.error = errorMessage(error)
    else if (!this.state.error) this.state.error = 'Unable to connect to Hermes. Retrying…'
    this.state.activity = 'Connection lost. Hermes may still be running.'
    clearTimeout(this.retryTimer)
    const delay = Math.min(1000 * 2 ** this.attempts++, 30_000)
    this.retryTimer = setTimeout(() => { void this.connect() }, delay)
  }

  private resetListRequest() {
    this.listRequest?.finish()
    this.listRequest = undefined
    this.state.listLoading = false
    this.state.listMoreLoading = false
  }

  async refreshSessions(more = false): Promise<void> {
    if (this.options.isolated || this.stopped) return
    const previous = this.listRequest
    if (previous?.current()) {
      if (more && !this.state.listMoreLoading) {
        this.state.listMoreLoading = true
        await previous.finished
        if (previous.scopeCurrent()) return this.refreshSessions(true)
      }
      return
    }
    const connectionGeneration = this.connectionGeneration
    const { endpoint, principal, launchProfile } = this.state
    const profile = this.configuredProfile
    const scopeCurrent = () => !this.stopped && connectionGeneration === this.connectionGeneration && profile === this.configuredProfile
      && endpoint === this.state.endpoint && principal === this.state.principal && launchProfile === this.state.launchProfile
    let finish!: () => void
    const finished = new Promise<void>(resolve => { finish = resolve })
    const request = { current: (): boolean => this.listRequest === request && scopeCurrent(), scopeCurrent, finished, finish }
    this.listRequest = request
    const offset = more ? this.state.sessionsOffset : 0
    const end = more ? offset : this.state.sessionsOffset
    this.state.listLoading = true
    this.state.listMoreLoading = more
    this.state.listError = ''
    try {
      let next = offset
      let total = this.state.total
      const rows: SessionRow[] = []
      do {
        const page = await this.api.sessions(profile, next)
        if (!request.current()) return
        if (Object.values(page.storage || {}).includes('corrupt')) throw new Error('Hermes session storage is unavailable.')
        rows.push(...page.sessions)
        const cursor = (page.offset ?? next) + (page.limit ?? 20)
        if (cursor <= next) throw new Error('Hermes returned an invalid chat list cursor.')
        next = cursor
        total = page.total
      } while (!more && next < end && next < total)
      const sessions = more ? [...this.state.sessions, ...rows] : rows
      this.state.sessions = sessions.filter((row, index) => sessions.findIndex(existing => existing.id === row.id && existing.profile === row.profile) === index)
      this.state.sessionsOffset = next
      this.state.total = total
      void this.refreshActiveSessions()
    } catch (error) {
      if (!request.current()) return
      if (!this.handleAuth(error)) this.state.listError = errorMessage(error)
    } finally { request.finish(); if (request.current()) this.resetListRequest() }
  }

  private applyModelInfo(info: SessionModelInfo) {
    if (typeof info.model === 'string') {
      this.state.model = info.model
      this.sessionModelKnown = Boolean(info.model)
    }
    if (typeof info.provider === 'string') this.state.provider = info.provider
    if (typeof info.reasoning_effort === 'string') this.state.reasoning = info.reasoning_effort
    if (typeof info.reasoning_effort_wire === 'string') this.state.reasoningWire = info.reasoning_effort_wire
    if (['model', 'provider', 'reasoning_effort', 'reasoning_effort_wire'].some(key => typeof info[key as keyof SessionModelInfo] === 'string')) this.settingsRevision++
  }

  async providerQuota(provider: string, profile?: string) {
    if (this.stopped || this.state.connection !== 'ready') throw new Error('Connect to Hermes to check quota.')
    return providerQuota(this.gateway, provider, profile)
  }

  async refreshSettings() {
    if (this.stopped || this.state.connection !== 'ready' || this.state.settingsPending || this.settingsMutation) return
    const read = ++this.settingsReadGeneration
    const generation = this.selectionGeneration
    const connection = this.connectionGeneration
    const revision = this.settingsRevision
    this.state.settingsLoading = true
    this.state.settingsError = ''
    try {
      const [inventory, reasoning] = await Promise.all([
        this.gateway.request<ModelInventory>('model.options', { session_id: this.state.runtime || undefined, profile: this.state.profile, explicit_only: true }),
        this.gateway.request<{ value?: string }>('config.get', { key: 'reasoning', session_id: this.state.runtime || undefined, profile: this.state.profile }),
      ])
      if (this.stopped || read !== this.settingsReadGeneration || generation !== this.selectionGeneration || connection !== this.connectionGeneration) return
      if (!Array.isArray(inventory.providers)) throw new Error('Model choices are unavailable from this Hermes gateway.')
      this.state.modelProviders = inventory.providers
      if (revision === this.settingsRevision) {
        // A lazy runtime's inventory can still report the profile default after a session-scoped switch.
        if (!this.state.runtime || !this.sessionModelKnown) {
          this.state.model = inventory.model || this.state.model
          this.state.provider = inventory.provider || this.state.provider
        }
        this.state.reasoning = reasoning.value || this.state.reasoning
      }
    } catch (error) {
      if (!this.stopped && read === this.settingsReadGeneration && generation === this.selectionGeneration && connection === this.connectionGeneration) this.state.settingsError = errorMessage(error)
    } finally { if (read === this.settingsReadGeneration) this.state.settingsLoading = false }
  }

  private async ensureSettingsSession(): Promise<number | undefined> {
    if (this.state.connection !== 'ready' || this.state.running || this.state.compressing || this.state.sending || this.state.actionPending || this.settingsMutation || this.stopped) return undefined
    this.settingsMutation = true
    this.state.settingsPending = true
    if (!this.state.runtime) {
      const draft = this.state.draft
      const creation = this.newChat()
      const generation = this.selectionGeneration
      await creation
      if (generation !== this.selectionGeneration) {
        this.settingsMutation = false
        this.state.settingsPending = false
        void this.refreshSettings()
        return undefined
      }
      this.state.draft = draft
    }
    const ready = Boolean(this.state.runtime && this.state.connection === 'ready')
    this.state.settingsPending = ready
    if (!ready) this.settingsMutation = false
    return ready ? this.selectionGeneration : undefined
  }

  private settingsSelectionCurrent(generation: number | undefined): generation is number {
    if (generation === undefined) return false
    if (generation === this.selectionGeneration && this.state.connection === 'ready' && !this.stopped) return true
    this.settingsMutation = false
    this.state.settingsPending = false
    void this.refreshSettings()
    return false
  }

  cancelModelChange() {
    if (!this.state.modelConfirmation || this.state.settingsPending) return
    this.state.modelConfirmation = undefined
    this.onModelCancelled()
  }

  async chooseModel(choice: ModelChoice, confirmed = false) {
    if (!this.scopeUsable()) return
    const provider = this.state.modelProviders.find(provider => provider.slug === choice.provider)
    if (!provider?.models.includes(choice.model) || provider.authenticated === false || provider.unavailable_models?.includes(choice.model)) return
    if (confirmed && (!this.state.modelConfirmation || this.state.modelConfirmation.model !== choice.model || this.state.modelConfirmation.provider !== choice.provider)) return
    if (this.state.settingsPending || this.settingsMutation) return
    const generation = await this.ensureSettingsSession()
    if (!this.settingsSelectionCurrent(generation)) return
    this.onModelRequested({ ...choice })
    this.state.settingsPending = true
    this.state.settingsError = ''
    this.state.settingsNotice = ''
    this.state.modelConfirmation = undefined
    this.settingsRevision++
    try {
      const result = await this.gateway.request<ModelChangeResult>('config.set', {
        key: 'model', value: modelSwitchValue(choice), session_id: this.state.runtime,
        profile: this.state.profile, scope: 'session', confirm_expensive_model: confirmed,
      }, 300_000)
      if (generation !== this.selectionGeneration || this.stopped) return
      if (result.confirm_required) {
        this.state.modelConfirmation = { ...choice, message: result.confirm_message || 'Hermes requires confirmation before switching to this model.' }
        return
      }
      if (result.info) this.applyModelInfo(result.info)
      else if (!result.deferred) this.applyModelInfo({ model: choice.model, provider: choice.provider, reasoning_effort_wire: '' })
      this.state.settingsNotice = [result.warning, result.deferred ? 'Model change queued for the next turn.' : ''].filter(Boolean).join(' ')
      if (!result.deferred) await this.onModelApplied({ model: this.state.model, provider: this.state.provider })
    } catch (error) {
      if (generation === this.selectionGeneration && !this.stopped) this.state.settingsError = error instanceof ConnectionLost
        ? 'The model change may have reached Hermes. Reconnect to check its current setting.' : errorMessage(error)
    } finally {
      if (generation === this.selectionGeneration && !this.stopped && this.scopeUsable()) await this.onSessionPrepared()
      this.settingsMutation = false
      this.state.settingsPending = false
      if (!this.state.settingsError) void this.refreshSettings()
    }
  }

  async chooseReasoning(effort: string) {
    if (!this.scopeUsable()) return
    if (!reasoningEfforts.includes(effort)) return
    const generation = await this.ensureSettingsSession()
    if (!this.settingsSelectionCurrent(generation)) return
    const revision = ++this.settingsRevision
    this.state.settingsPending = true
    this.state.settingsError = ''
    this.state.settingsNotice = ''
    try {
      const result = await this.gateway.request<{ value?: string }>('config.set', {
        key: 'reasoning', value: effort, scope: 'session', session_id: this.state.runtime, profile: this.state.profile,
      })
      if (generation !== this.selectionGeneration || this.stopped) return
      if (revision === this.settingsRevision && result.value) { this.state.reasoning = result.value; this.state.reasoningWire = '' }
    } catch (error) {
      if (generation === this.selectionGeneration && !this.stopped) this.state.settingsError = error instanceof ConnectionLost
        ? 'The reasoning change may have reached Hermes. Reconnect to check its current setting.' : errorMessage(error)
    } finally {
      if (generation === this.selectionGeneration && !this.stopped && this.scopeUsable()) await this.onSessionPrepared()
      this.settingsMutation = false
      this.state.settingsPending = false
      if (!this.state.settingsError) void this.refreshSettings()
    }
  }

  private resetSettings() {
    this.settingsReadGeneration++
    this.sessionModelKnown = false
    this.state.settingsLoading = false
    this.state.settingsPending = this.settingsMutation
    this.state.settingsError = ''
    this.state.settingsNotice = ''
    this.state.modelConfirmation = undefined
    this.state.model = ''
    this.state.provider = ''
    this.state.reasoning = ''
    this.state.reasoningWire = ''
  }

  visibleSessions(): SessionRow[] {
    const query = this.state.searchQuery.trim().toLocaleLowerCase()
    if (!query) return this.state.sessions
    const titleMatches = this.state.sessions.filter(session =>
      (session.title || '').toLocaleLowerCase().includes(query) || session.id.toLocaleLowerCase().includes(query))
    const seen = new Set<string>()
    return [...titleMatches, ...this.state.searchResults].filter(session => {
      const key = JSON.stringify([session.profile, session.id])
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }

  searchConversations(query: string) {
    clearTimeout(this.searchTimer)
    const generation = ++this.searchGeneration
    this.state.searchQuery = query
    this.state.searchResults = []
    this.state.searchError = ''
    this.state.searchLoading = Boolean(query.trim())
    if (!query.trim() || this.stopped) return
    this.searchTimer = setTimeout(() => { void this.fetchSearch(query.trim(), generation) }, 250)
  }

  private async fetchSearch(query: string, generation: number) {
    const connection = this.connectionGeneration
    try {
      const result = await this.api.searchSessions(query, this.configuredProfile)
      if (this.stopped || generation !== this.searchGeneration || connection !== this.connectionGeneration) return
      this.state.searchResults = result.results
    } catch (error) {
      if (!this.stopped && generation === this.searchGeneration && connection === this.connectionGeneration && !this.handleAuth(error)) {
        this.state.searchError = errorMessage(error)
      }
    } finally {
      if (!this.stopped && generation === this.searchGeneration) this.state.searchLoading = false
    }
  }

  hasUnreadReply(row: SessionRow) {
    const profile = row.profile || this.configuredProfile || this.state.profile
    return this.state.unreadReplies.some(reply => reply.id === row.id && reply.profile === profile)
  }

  private rememberRuntime() {
    if (this.state.runtime && this.state.selected) this.registerRuntime(this.state.runtime, this.state.selected, this.state.profile)
  }

  private registerRuntime(runtime: string, id: string, profile?: string) {
    const scope = JSON.stringify([profile, id])
    for (const [previous, session] of this.runtimeSessions) {
      if (previous !== runtime && session.id === id && session.profile === profile) {
        this.runtimeSessions.delete(previous)
        this.processRequests.delete(scope)
        this.processVerified.delete(scope)
        const unknown = (this.state.processesBySession.get(scope) || []).map(process => process.status === 'running' ? { ...process, status: 'unknown' as const } : process)
        this.state.processesBySession.set(scope, unknown)
        if (scope === this.taskScope()) this.state.processes = unknown
        this.invalidateProcessStops(scope)
      }
    }
    this.runtimeSessions.set(runtime, { id, profile })
  }

  private markReplyRead() {
    this.state.unreadReplies = this.state.unreadReplies.filter(reply => reply.id !== this.state.selected || reply.profile !== this.state.profile)
  }

  private observeReply(event: GatewayEvent) {
    if (this.stopped || !['message.complete', 'background.complete'].includes(event.type) || !event.session_id) return
    const session = this.runtimeSessions.get(event.session_id)
    if (!session) return
    if (event.seq !== undefined) {
      const previous = this.replySequences.get(event.session_id) || 0
      if (event.seq <= previous) return
      this.replySequences.set(event.session_id, event.seq)
    }
    if (event.payload?.error || ['interrupted', 'failed', 'error'].includes(String(event.payload?.status))) return
    if (event.type === 'message.complete') this.onReply(session)
    if (session.id === this.state.selected && session.profile === this.state.profile && this.state.connection === 'ready') return
    if (!this.state.unreadReplies.some(reply => reply.id === session.id && reply.profile === session.profile)) {
      this.state.unreadReplies.push(session)
    }
  }

  sessionStatus(row: SessionRow): 'working' | 'waiting' | undefined {
    const profile = row.profile || this.configuredProfile || this.state.profile
    if (row.id === this.state.selected && this.state.runtime && profile === this.state.profile) {
      if (!this.state.running) return this.state.compressing || this.state.tasks.some(taskRunning) ? 'working' : undefined
      return this.state.approvals.length || this.state.requests.length ? 'waiting' : 'working'
    }
    const active = this.state.activeSessions.find(session => session.session_key === row.id && session.profile === profile)
    if (active?.status === 'working' || active?.status === 'waiting') return active.status
    const scope = JSON.stringify([profile, row.id])
    return this.taskCache.get(scope)?.some(taskRunning) ? 'working' : undefined
  }

  sessionProcessCount(row: SessionRow): number {
    if (this.state.connection !== 'ready') return 0
    const profile = row.profile || this.configuredProfile || this.state.profile
    const scope = JSON.stringify([profile, row.id])
    if (this.state.processErrorsBySession.get(scope)) return 0
    const processes = row.id === this.state.selected && profile === this.state.profile
      ? this.state.processes : this.state.processesBySession.get(scope) || []
    return processes.filter(process => process.status === 'running').length
  }

  private async refreshActiveSessions() {
    if (this.options.isolated) return
    if (this.stopped || !['ready', 'recovering'].includes(this.state.connection)) return
    const generation = this.connectionGeneration
    if (this.activeRequestGeneration === generation) return
    this.activeRequestGeneration = generation
    const revision = this.activeRevision
    const profile = this.configuredProfile || this.state.sessions[0]?.profile || this.state.profile
    try {
      const result = await this.gateway.request<{ sessions: ActiveSession[] }>('session.active_list', { profile })
      if (!this.stopped && generation === this.connectionGeneration && revision === this.activeRevision && Array.isArray(result.sessions)) {
        this.state.activeSessions = result.sessions.map(session => ({ ...session, profile }))
        for (const session of result.sessions) this.registerRuntime(session.id, session.session_key, profile)
      }
    } catch {
      // Older gateways may not support this optional read-only status probe.
      // Selected-conversation status still comes from resume and live events.
    } finally {
      if (this.activeRequestGeneration === generation) this.activeRequestGeneration = undefined
    }
  }

  private taskScope() { return JSON.stringify([this.state.profile, this.state.selected]) }

  private processError(scope: string, error: string) {
    this.state.processErrorsBySession.set(scope, error)
    if (scope === this.taskScope()) this.state.processError = error
  }

  private invalidateProcessStops(scope: string) {
    for (const key of this.processStopRequests.keys()) {
      if ((JSON.parse(key) as [string, string])[0] !== scope) continue
      this.processStopRequests.delete(key)
      this.state.processStops.delete(key)
    }
  }

  private invalidateProcesses() {
    for (const [scope, processes] of this.state.processesBySession) {
      const unknown = processes.map(process => process.status === 'running' ? { ...process, status: 'unknown' as const } : process)
      this.state.processesBySession.set(scope, unknown)
      if (scope === this.taskScope()) this.state.processes = unknown
    }
    for (const key of this.state.processStops) {
      const [scope] = JSON.parse(key) as [string, string]
      this.processError(scope, 'The process stop may have reached Hermes. Reconnect to check; it will not be retried automatically.')
    }
  }

  async refreshProcesses() {
    if (this.stopped || this.state.connection !== 'ready') return
    const connection = this.connectionGeneration
    const sessions = [...this.runtimeSessions].sort(([, a], [, b]) => Number(b.id === this.state.selected && b.profile === this.state.profile) - Number(a.id === this.state.selected && a.profile === this.state.profile))
    for (let offset = 0; offset < sessions.length; offset += 4) {
      if (this.stopped || connection !== this.connectionGeneration || this.state.connection !== 'ready') return
      await Promise.all(sessions.slice(offset, offset + 4).map(([runtime, session]) => this.refreshProcessScope(runtime, session)))
    }
  }

  private async refreshProcessScope(runtime: string, session: { id: string; profile?: string }) {
    const scope = JSON.stringify([session.profile, session.id])
    if (this.stopped || this.state.connection !== 'ready' || this.processRequests.has(scope) || this.runtimeSessions.get(runtime) !== session) return
    const request = {}
    this.processRequests.set(scope, request)
    const connection = this.connectionGeneration
    const selection = this.selectionGeneration
    const liveObservation = scope === this.taskScope() && this.processVerified.has(scope)
    const revisions = new Map(this.processRevisions.get(scope))
    try {
      const result = await this.gateway.request<{ processes: unknown[] }>('process.list', { session_id: runtime, profile: session.profile })
      if (this.stopped || connection !== this.connectionGeneration || this.processRequests.get(scope) !== request) return
      if (!Array.isArray(result.processes)) throw new Error('Process status is unavailable from this Hermes gateway.')
      const preserveOutput = new Set([...this.processRevisions.get(scope) || []].filter(([id, revision]) => revision !== revisions.get(id)).map(([id]) => id))
      const processes = reconcileProcesses(this.state.processesBySession.get(scope) || [], result.processes, preserveOutput)
      this.applyProcesses(scope, processes, liveObservation && selection === this.selectionGeneration)
      this.processVerified.add(scope)
      this.processError(scope, '')
    } catch {
      if (!this.stopped && connection === this.connectionGeneration && this.processRequests.get(scope) === request) this.processError(scope, 'Process status unavailable. Reconnect or retry to check.')
    } finally { if (this.processRequests.get(scope) === request) this.processRequests.delete(scope) }
  }

  private applyProcessEvent(scope: string, event: GatewayEvent) {
    if (this.stopped || !['agent.terminal.output', 'terminal.close'].includes(event.type)) return
    const payload = event.payload || {}
    if (typeof payload.process_id !== 'string') return
    const previous = this.state.processesBySession.get(scope) || []
    const process = previous.find(process => process.id === payload.process_id)
    if (event.type === 'agent.terminal.output' && typeof payload.chunk === 'string' && process && process.status !== 'exited') {
      const revisions = this.processRevisions.get(scope) || new Map<string, number>()
      revisions.set(process.id, (revisions.get(process.id) || 0) + 1)
      this.processRevisions.set(scope, revisions)
      const processes = previous.map(row => row === process ? { ...row, status: 'running' as const, output: (row.output + payload.chunk).slice(-processOutputLimit) } : row)
      this.state.processesBySession.set(scope, processes)
      if (scope === this.taskScope()) this.state.processes = processes
    } else void this.refreshProcesses()
  }

  private applyProcesses(scope: string, processes: ChatProcess[], liveObservation = this.processVerified.has(scope)) {
    const previous = this.state.processesBySession.get(scope) || []
    const results = this.processResults.get(scope) || []
    for (const process of processes) {
      if (process.status !== 'exited') continue
      const existing = results.find(result => result.message.metadata?.process_id === process.id)
      const observed = previous.some(row => row.id === process.id && row.status !== 'exited')
      const message: Message = {
        key: existing?.message.key || `process-${crypto.randomUUID()}`, role: 'system', kind: 'process_complete', text: process.output,
        metadata: { process_id: process.id, exit_code: process.exitCode, display_text: `${process.command} · ${process.reason || 'exited'}${process.exitCode === undefined ? '' : ` · exit ${process.exitCode}`}` },
      }
      if (existing) existing.message = message
      else results.push({ message, after: liveObservation && observed && scope === this.taskScope() && this.state.connection === 'ready' ? this.state.messages.at(-1) : undefined })
    }
    this.processResults.set(scope, results)
    this.state.processesBySession.set(scope, processes)
    if (scope === this.taskScope()) {
      this.state.processes = processes
      this.state.messages = this.restoreProcessResults(this.state.messages, scope)
    }
  }

  private restoreProcessResults(messages: Message[], scope: string) {
    const cached = this.processResults.get(scope) || []
    const keys = new Set(cached.map(result => result.message.key))
    const result = messages.filter(row => !keys.has(row.key))
    for (const { message, after } of cached) {
      if (result.some(row => row.key === message.key || row.kind === 'process_complete' && row.metadata?.process_id === message.metadata?.process_id)) continue
      const index = after ? result.findLastIndex(row => row.key === after.key || after.rowId !== undefined && row.rowId === after.rowId || row.role === after.role && row.text === after.text) : -1
      const streamingTail = this.state.running && scope === this.taskScope() && index === result.length - 1 && result[index]?.role === 'assistant'
      result.splice(streamingTail ? index : index + 1, 0, message)
    }
    return result
  }

  private async refreshTasks() {
    if (this.stopped || this.state.connection !== 'ready' || !this.state.runtime || this.taskRequest) return
    const request = {}
    this.taskRequest = request
    const generation = this.selectionGeneration
    const connection = this.connectionGeneration
    const revision = this.taskRevision
    try {
      const roster = await this.gateway.request<SubagentRoster>('subagent.list', {
        session_id: this.state.runtime, profile: this.state.profile,
      })
      if (this.stopped || generation !== this.selectionGeneration || connection !== this.connectionGeneration || revision !== this.taskRevision) return
      if (!Array.isArray(roster.subagents)) return
      const previous = this.state.tasks
      // The first roster after recovery is not an observed completion of stale cached work.
      const liveObservation = this.taskRosterObservation?.selection === generation && this.taskRosterObservation?.connection === connection
      this.state.tasks = reconcileTasks(previous, roster).flatMap(task => {
        const existing = previous.find(row => row.key === task.key)
        const observed = Boolean(liveObservation && existing && (taskRunning(existing) || existing.status === 'unknown') && !taskRunning(task) && task.status !== 'unknown')
        return anchorFinishedTasks([task], this.state.messages, observed)
      })
      this.taskRosterObservation = { selection: generation, connection }
      this.taskCache.set(this.taskScope(), this.state.tasks)
      this.state.taskError = ''
    } catch {
      if (!this.stopped && generation === this.selectionGeneration && connection === this.connectionGeneration) {
        this.state.taskError = 'Background task status unavailable.'
      }
    } finally { if (this.taskRequest === request) this.taskRequest = undefined }
  }

  private applyTaskEvent(event: GatewayEvent) {
    const tasks = taskEvent(this.state.tasks, event)
    if (tasks === this.state.tasks) return
    this.taskRevision++
    this.state.tasks = anchorFinishedTasks(tasks, this.state.messages, true)
    this.taskCache.set(this.taskScope(), this.state.tasks)
  }

  private rememberActiveSession() {
    this.rememberRuntime()
    if (this.state.runtime && this.state.selected) {
      const current: ActiveSession & { profile?: string } = {
        id: this.state.runtime, session_key: this.state.selected, profile: this.state.profile,
        status: this.state.running || this.state.compressing ? (this.state.approvals.length || this.state.requests.length ? 'waiting' : 'working') : 'idle',
      }
      this.state.activeSessions = [...this.state.activeSessions.filter(session => session.id !== current.id || session.profile !== current.profile), current]
      this.activeRevision++
    }
  }

  async open(id: string, profile = this.configuredProfile, restoring = false) {
    if (!this.scopeUsable(profile)) return
    if (['expired', 'reconnecting', 'connecting', 'closed'].includes(this.state.connection)) return
    this.restorePending = false
    this.taskCache.set(this.taskScope(), this.state.tasks)
    this.rememberActiveSession()
    this.rememberReasoning()
    this.clearCompression()
    this.drafts.set(this.state.selected, this.state.draft)
    this.imageDrafts.set(JSON.stringify([this.state.selected, this.state.profile]), this.state.images)
    const generation = ++this.selectionGeneration
    const connection = this.connectionGeneration
    const { endpoint, principal, launchProfile } = this.state
    const ownsHistory = () => !this.stopped && generation === this.selectionGeneration && connection === this.connectionGeneration
      && endpoint === this.state.endpoint && principal === this.state.principal && launchProfile === this.state.launchProfile
      && this.state.profile === profile && this.scopeUsable(profile)
    const previousId = this.state.selected
    const previousHistory = previousId === id && this.loadedHistory?.scope === this.historyScope(id, profile) ? this.loadedHistory.window : undefined
    this.state.selected = id
    this.state.profile = profile
    this.state.tasks = this.taskCache.get(this.taskScope()) || []
    this.state.processes = this.state.processesBySession.get(this.taskScope()) || []
    this.state.processError = this.state.processErrorsBySession.get(this.taskScope()) || ''
    this.state.taskError = ''
    this.taskRequest = undefined
    this.state.runtime = ''
    this.resetSettings()
    this.state.olderLoading = false
    this.state.draft = this.drafts.get(id) || ''
    this.state.uncertain = this.uncertain.has(id)
    this.state.sending = false
    this.state.actionPending = false
    this.state.error = ''
    this.state.activity = ''
    this.state.approvals = []
    this.state.requests = []
    this.state.title = this.state.sessions.find(row => row.id === id)?.title || 'Chat'
    if (id !== previousId) { this.state.messages = []; this.state.hasOlder = false }
    this.location.select(id)
    this.state.connection = 'recovering'
    this.recovering = true
    this.buffered = []
    this.bufferedRequests = []

    try {
      // Read the bounded transcript before the live snapshot. If a turn commits
      // in between, read again so the snapshot cannot retire unseen messages.
      let page: HistoryPage
      try {
        page = await this.api.history(id, profile)
      } catch (error) {
        if (generation !== this.selectionGeneration) return
        if (!(error instanceof HttpError) || error.status !== 404) throw error
        // Fresh Hermes drafts have a stored key before their first database row.
        // Resume that exact key; accept missing history only for a proven empty draft.
        const draftSnapshot = await this.gateway.request<Snapshot>('session.resume', {
          source: 'desktop',
          session_id: id, profile, omit_messages: true,
          inline_images: false, close_on_disconnect: false,
        })
        if (generation !== this.selectionGeneration) return
        const stored = draftSnapshot.stored_session_id || draftSnapshot.info.stored_session_id || id
        if (draftSnapshot.info.lazy && draftSnapshot.message_count === 0 && !draftSnapshot.running && !draftSnapshot.inflight) {
          page = {
            session_id: stored, profile: draftSnapshot.info.profile_name || profile, messages: [],
            pagination: { returned: 0, offset: 0, limit: 50 },
          }
        } else page = await this.api.history(stored, profile)
      }
      if (!ownsHistory()) return
      let window = await historyWindow(page, (id, profile, offset) => this.api.history(id, profile, offset), ownsHistory)
      if (!window) return
      if (window.error instanceof HttpError && window.error.status === 401) throw window.error
      let snapshot = await this.gateway.request<Snapshot>('session.resume', {
        source: 'desktop',
        session_id: page.session_id, profile: page.profile || profile,
        omit_messages: true, inline_images: false, close_on_disconnect: false,
      })
      if (generation !== this.selectionGeneration) return
      for (let pass = 0; this.buffered.some(event => event.type === 'message.complete' && event.session_id === snapshot.session_id); pass++) {
        if (pass >= 3) throw new Error('Hermes is changing too quickly to recover. Retry when the turn settles.')
        this.buffered = []
        page = await this.api.history(snapshot.stored_session_id || page.session_id, page.profile || profile)
        if (!ownsHistory()) return
        const refreshed = await historyWindow(page, (id, profile, offset) => this.api.history(id, profile, offset), ownsHistory)
        if (!refreshed) return
        window = refreshed
        if (window.error instanceof HttpError && window.error.status === 401) throw window.error
        snapshot = await this.gateway.request<Snapshot>('session.resume', {
          source: 'desktop',
          session_id: page.session_id, profile: page.profile || profile, omit_messages: true,
          inline_images: false, close_on_disconnect: false,
        })
        if (generation !== this.selectionGeneration) return
      }
      const eventBoundary = this.buffered.length
      const requestBoundary = this.bufferedRequests.length
      const stored = snapshot.stored_session_id || snapshot.info.stored_session_id || page.session_id
      if (previousHistory && page.session_id === stored && page.profile === profile) window = retainHistory(previousHistory, window)
      this.loadedHistory = { scope: this.historyScope(stored, page.profile || profile), window }
      this.state.selected = stored
      this.state.runtime = snapshot.session_id
      this.state.profile = page.profile || profile
      this.state.images = this.imageDrafts.get(JSON.stringify([stored, this.state.profile])) || []
      this.applyModelInfo(snapshot.info)
      this.state.title = snapshot.info.title || this.state.title
      this.state.messages = this.restoreCommandOutputs(restoreReasoning(restoreInflight(window.messages, snapshot), this.reasoningCache.get(JSON.stringify([stored, this.state.profile])) || []), stored, this.state.profile)
      this.state.tasks = anchorFinishedTasks(this.state.tasks, this.state.messages)
      this.taskCache.set(this.taskScope(), this.state.tasks)
      this.state.historyOffset = window.offset
      this.state.running = Boolean(snapshot.running ?? snapshot.info.running)
      this.state.messages = this.restoreProcessResults(this.state.messages, this.taskScope())
      this.state.hasOlder = window.hasOlder
      this.state.activity = this.state.running ? 'Hermes is working' : ''
      this.state.error = snapshot.inflight?.error || (window.error ? errorMessage(window.error) : '')
      this.state.approvals = snapshot.pending_approval ? [snapshot.pending_approval] : []
      this.state.requests = (snapshot.open_requests || []).filter(request => this.matchesRequest(request))
      const approvals = await this.gateway.request<{ approvals: Approval[] }>('approval.pending', {
        session_id: snapshot.session_id, profile: this.state.profile,
      })
      if (generation !== this.selectionGeneration) return
      this.state.approvals = approvals.approvals
      if (stored !== id) {
        this.state.draft ||= this.drafts.get(stored) || ''
        this.drafts.set(stored, this.state.draft)
        this.drafts.delete(id)
        if (this.uncertain.delete(id)) this.uncertain.add(stored)
        this.state.uncertain = this.uncertain.has(stored)
        this.state.sessions = this.state.sessions.map(row => row.id === id ? { ...row, id: stored } : row)
      }
      this.location.select(stored)
      if (this.state.profile) this.lastChat.write({ id: stored, profile: this.state.profile })
      for (const event of this.buffered.slice(0, eventBoundary)) {
        if (event.session_id === snapshot.session_id) this.applyTaskEvent(event)
      }
      for (const event of this.buffered.slice(0, eventBoundary)) {
        if (event.session_id === snapshot.session_id && event.seq !== undefined) {
          this.sequence.set(event.session_id, Math.max(this.sequence.get(event.session_id) || 0, event.seq))
        }
      }
      const eventsAfterSnapshot = this.buffered.slice(eventBoundary)
      const requestsAfterSnapshot = this.bufferedRequests.slice(requestBoundary)
      this.recovering = false
      this.buffered = []
      this.bufferedRequests = []
      this.state.connection = 'ready'
      this.rememberRuntime()
      this.markReplyRead()
      for (const request of requestsAfterSnapshot) {
        if (this.matchesRequest(request)) this.addRequest(request)
      }
      for (const event of eventsAfterSnapshot) this.receiveEvent(event)
      void this.refreshTasks()
      void this.refreshProcesses()
      void this.refreshSettings()
    } catch (error) {
      if (generation !== this.selectionGeneration) return
      this.recovering = false
      if (restoring) throw error
      if (this.handleAuth(error)) return
      if (error instanceof ConnectionLost) this.scheduleReconnect()
      else { this.state.connection = 'failed'; this.state.error = errorMessage(error) }
    }
  }

  async newChat() {
    if (!this.scopeUsable() || this.state.connection !== 'ready' || this.state.sending || this.state.actionPending) return
    this.restorePending = false
    this.lastChat.write()
    this.location.select('')
    this.taskCache.set(this.taskScope(), this.state.tasks)
    this.rememberActiveSession()
    this.rememberReasoning()
    this.clearCompression()
    this.drafts.set(this.state.selected, this.state.draft)
    this.imageDrafts.set(JSON.stringify([this.state.selected, this.state.profile]), this.state.images)
    const generation = ++this.selectionGeneration
    this.state.connection = 'recovering'
    try {
      const result = await this.gateway.request<Snapshot>('session.create', {
        source: 'desktop',
        profile: this.configuredProfile, close_on_disconnect: false,
        idempotency_key: crypto.randomUUID(),
      })
      if (generation !== this.selectionGeneration) return
      this.state.selected = result.stored_session_id || result.info.stored_session_id || ''
      this.state.runtime = result.session_id
      this.state.profile = this.configuredProfile || result.info.profile_name || undefined
      this.resetSettings()
      this.applyModelInfo(result.info)
      this.state.messages = []
      this.state.tasks = []
      this.state.processes = []
      this.state.processError = ''
      this.state.taskError = ''
      this.taskRequest = undefined
      this.state.approvals = []
      this.state.requests = []
      this.state.title = 'New chat'
      this.state.draft = ''
      this.state.images = []
      this.state.running = false
      this.state.uncertain = false
      this.state.error = ''
      this.state.activity = ''
      this.state.hasOlder = false
      this.location.select(this.state.selected)
      this.state.connection = 'ready'
      this.rememberRuntime()
      this.markReplyRead()
      await this.onSessionPrepared()
      if (generation !== this.selectionGeneration || !this.scopeUsable()) return
      await this.refreshSessions()
      void this.refreshSettings()
    } catch (error) {
      if (generation !== this.selectionGeneration) return
      if (this.handleAuth(error)) return
      this.state.error = error instanceof ConnectionLost ? 'Chat creation outcome is unknown. Check the session list before creating another chat.' : errorMessage(error)
      if (error instanceof ConnectionLost) this.scheduleReconnect()
      else this.state.connection = 'ready'
    }
  }

  async commands() {
    if (!this.scopeUsable() || this.state.connection !== 'ready') throw new Error('Connect to Hermes to load commands.')
    return commandCatalog(this.gateway, this.state.runtime, this.state.profile)
  }

  private async sendCommand(text: string) {
    let generation = this.selectionGeneration
    const selected = this.state.selected
    const profile = this.state.profile
    this.state.sending = true
    this.state.error = ''
    const command = slashCommand(text)
    const compressionCommand = !!command && ['compress', 'compact'].includes(command.name)
    if (compressionCommand) {
      this.state.compressing = true
      this.state.compressionDetail = 'Summarizing earlier messages.'
    }
    try {
      const result = await executeCommand(this.gateway, text, this.state.runtime, profile, () => generation === this.selectionGeneration && !this.stopped && this.state.connection === 'ready')
      if (generation !== this.selectionGeneration || this.stopped || this.state.connection !== 'ready') return
      const output = result.type === 'exec' || result.type === 'plugin' ? result.output : 'notice' in result ? result.notice : ''
      if ('message' in result && result.type !== 'prefill') {
        if (!result.message.trim()) throw new Error('Hermes returned an empty command prompt.')
        if (this.state.running) throw new Error('The chat is now busy. The command prompt was not sent.')
        if (output) this.commandOutput(text, output)
        this.clearCompression()
        await this.submitPrompt(result.message, result.display || text, text)
        return
      }
      const draft = this.state.draft.trim() === text ? '' : this.state.draft
      this.state.draft = draft
      this.drafts.set(selected, draft)
      if (compressionCommand && 'pending' in result && result.pending) {
        if (this.state.compressing && output) this.state.compressionDetail = output
        if (output) this.commandOutput(text, output)
        return
      }
      const recovery = this.open(selected, profile)
      generation = this.selectionGeneration
      await recovery
      if (generation !== this.selectionGeneration || this.stopped) return
      if ('message' in result && result.type === 'prefill') {
        if (!draft && !this.state.draft) this.state.draft = result.message
        else this.commandOutput(text, `Your newer draft was kept. Hermes returned this text to edit:\n\n${result.message}`)
      }
      if (output) this.commandOutput(text, output)
      void this.refreshSettings()
      void this.refreshTasks()
    } catch (error) {
      if (error instanceof ConnectionLost) {
        this.uncertain.add(selected)
        this.drafts.set(selected, text)
      }
      if (generation !== this.selectionGeneration) return
      this.state.uncertain = this.uncertain.has(selected)
      this.clearCompression()
      this.state.error = error instanceof ConnectionLost ? 'Command outcome is unknown. Check the chat before running it again.' : errorMessage(error)
      if (error instanceof ConnectionLost) this.scheduleReconnect()
    } finally {
      if (generation === this.selectionGeneration) this.state.sending = false
    }
  }

  private commandOutput(command: string, output: string) {
    const message: Message = { key: `command-${crypto.randomUUID()}`, role: 'system', kind: 'slash_command', name: command, text: output }
    const scope = JSON.stringify([this.state.selected, this.state.profile])
    this.commandOutputs.set(scope, [...(this.commandOutputs.get(scope) || []), { message, after: this.state.messages.at(-1) }])
    this.state.messages.push(message)
  }

  private restoreCommandOutputs(messages: Message[], selected: string, profile?: string) {
    const result = [...messages]
    for (const { message, after } of this.commandOutputs.get(JSON.stringify([selected, profile])) || []) {
      const index = after ? result.findLastIndex(row => row.key === after.key ||
        after.rowId !== undefined && row.rowId === after.rowId || row.role === after.role && row.text === after.text) : -1
      result.splice(index + 1, 0, message)
    }
    return result
  }

  async send() {
    if (!this.canSend()) return
    const text = this.state.draft.trim()
    if (slashCommand(text)) {
      if (this.state.images.length) { this.state.error = 'Send attachments with a message rather than a slash command.'; return }
      await this.sendCommand(text); return
    }
    await this.submitPrompt(text)
  }

  private async submitPrompt(text: string, display = text, draft = text) {
    const selected = this.state.selected
    const runtime = this.state.runtime
    const profile = this.state.profile
    const generation = this.selectionGeneration
    this.state.sending = true
    this.state.error = ''
    const images = [...this.state.images]
    const paths: string[] = []
    const files: string[] = []
    let submitted = false
    let attachingImage = false
    this.state.submission = 'none'
    try {
      for (const image of images) {
        if (isPdfAttachment(image)) {
          const result = await this.gateway.request<{ attached?: boolean; path?: string }>('file.attach', {
            session_id: runtime, profile, name: image.name, data_url: image.dataUrl,
          }, 60_000)
          const path = result?.path
          const quote = typeof path === 'string' && ['`', '"', "'"].find(value => !path.includes(value))
          if (result?.attached !== true || typeof path !== 'string' || !path.startsWith('/') || !fileReference(path) || !quote) {
            throw new Error('Hermes did not confirm the PDF upload. The message was not sent; your draft is retained.')
          }
          files.push(`@file:${quote}${path}${quote}`)
          if (generation !== this.selectionGeneration) throw new Error('Chat changed before the attachments were sent.')
          continue
        }
        attachingImage = true
        const result = await this.gateway.request<{ attached?: boolean; path?: string }>('image.attach_bytes', {
          session_id: runtime, profile, filename: image.name, content_base64: image.dataUrl.slice(image.dataUrl.indexOf(',') + 1),
        }, 60_000)
        if (result.attached !== true || typeof result.path !== 'string' || !result.path) {
          this.uncertain.add(selected)
          throw new Error('Hermes did not confirm the image upload. Check the chat before trying again.')
        }
        paths.push(result.path)
        if (generation !== this.selectionGeneration) throw new Error('Chat changed before the images were sent.')
      }
      if (generation !== this.selectionGeneration) throw new Error('Chat changed before the message was sent.')
      this.state.running = true
      const previews = images.filter(image => !isPdfAttachment(image)).map(image => image.dataUrl)
      this.state.messages.push({ key: `submitted-${crypto.randomUUID()}`, role: 'user', text: [display, ...files].filter(Boolean).join('\n'), timestamp: Date.now() / 1000, ...(previews.length ? { images: previews } : {}) })
      submitted = true
      const result = await this.gateway.request<{ status?: string }>('prompt.submit', { session_id: runtime, profile, text: [text, ...files].filter(Boolean).join('\n') })
      if (this.options.isolated && result?.status !== 'streaming') throw new ConnectionLost()
      this.state.submission = 'accepted'
      this.drafts.set(selected, '')
      this.imageDrafts.delete(JSON.stringify([selected, profile]))
      if (this.state.selected === selected && this.state.profile === profile) this.state.images = this.state.images.filter(image => !images.some(sent => sent.id === image.id))
      if (this.state.selected === selected && this.state.draft.trim() === draft) this.state.draft = ''
      if (generation !== this.selectionGeneration) return
      if (this.state.profile) this.lastChat.write({ id: selected, profile: this.state.profile })
      if (result.status && result.status !== 'streaming') this.state.activity = `Hermes accepted the prompt (${result.status}).`
    } catch (error) {
      const unknownPrompt = error instanceof ConnectionLost && (submitted || attachingImage)
      this.state.submission = unknownPrompt ? 'unknown' : 'rejected'
      if (!(error instanceof ConnectionLost)) {
        for (const path of paths) {
          try { await this.gateway.request('image.detach', { session_id: runtime, profile, path }) }
          catch { this.uncertain.add(selected) }
        }
      }
      if (error instanceof ConnectionLost) {
        if (unknownPrompt) this.uncertain.add(selected)
        else this.uncertain.delete(selected)
        this.drafts.set(selected, draft)
      }
      if (generation !== this.selectionGeneration) return
      this.state.uncertain = this.uncertain.has(selected)
      this.state.error = error instanceof ConnectionLost && !unknownPrompt ? 'PDF upload interrupted. Your message was not sent; reconnect and retry.' : errorMessage(error)
      if (error instanceof ConnectionLost) this.scheduleReconnect()
      else if (submitted) {
        await this.open(selected, profile)
        if (this.state.selected === selected) this.state.error = errorMessage(error)
      }
    } finally {
      if (generation === this.selectionGeneration) this.state.sending = false
    }
  }

  canSteer() {
    return this.scopeUsable() && this.state.connection === 'ready' && !!this.state.runtime && !!this.state.draft.trim() && this.state.running &&
      !this.state.images.length && !this.state.compressing && !this.state.readingImages && !this.state.sending &&
      !this.state.actionPending && !this.state.settingsPending && !this.state.uncertain &&
      !this.state.approvals.length && !this.state.requests.length
  }

  async steer() {
    if (!this.canSteer()) return
    const selected = this.state.selected, runtime = this.state.runtime, profile = this.state.profile
    const generation = this.selectionGeneration
    const draft = this.state.draft, text = draft.trim()
    const timestamp = Date.now() / 1000
    this.state.sending = true
    this.state.error = ''
    try {
      const result = await this.gateway.request<{ status: string; text?: string }>('session.steer', { session_id: runtime, profile, text })
      if (result.status !== 'queued') {
        if (generation === this.selectionGeneration) this.state.error = 'Hermes did not accept the steer. Your draft is retained; send it after the turn finishes.'
        return
      }
      if (this.drafts.get(selected) === draft) this.drafts.set(selected, '')
      if (this.state.selected === selected && this.state.profile === profile && this.state.draft === draft) this.state.draft = ''
      if (generation !== this.selectionGeneration) return
      this.state.messages.push({ key: `steer-${crypto.randomUUID()}`, role: 'user', kind: 'steer', text, timestamp })
      this.state.activity = 'Steer accepted by Hermes.'
    } catch (error) {
      if (error instanceof ConnectionLost) {
        this.uncertain.add(selected)
        if (!this.drafts.get(selected)) this.drafts.set(selected, draft)
      }
      if (generation !== this.selectionGeneration) return
      this.state.uncertain = this.uncertain.has(selected)
      this.state.error = errorMessage(error)
      if (error instanceof ConnectionLost) this.scheduleReconnect()
    } finally { if (generation === this.selectionGeneration) this.state.sending = false }
  }

  canSend() {
    return this.scopeUsable() && this.state.connection === 'ready' && Boolean(this.state.runtime && (this.state.draft.trim() || this.state.images.length)) &&
      !this.state.running && !this.state.compressing && !this.state.readingImages && !this.state.sending && !this.state.actionPending && !this.state.settingsPending && !this.state.modelConfirmation && !this.state.uncertain &&
      !this.state.approvals.length && !this.state.requests.length
  }

  quarantineUncertain(id = this.state.selected, profile = this.state.profile) {
    if (!id) return
    this.uncertain.add(id)
    if (this.state.selected === id && this.state.profile === profile) this.state.uncertain = true
  }

  acknowledgeUncertain() {
    this.uncertain.delete(this.state.selected)
    this.state.uncertain = false
  }

  async stop() {
    await this.action('session.interrupt', { session_id: this.state.runtime, profile: this.state.profile }, result => {
      if ((result as { status: string }).status === 'not_interrupted') {
        this.state.activity = 'Hermes did not interrupt a turn. Recovering its current state.'
        void this.open(this.state.selected, this.state.profile)
      } else this.state.activity = 'Stop requested; waiting for Hermes.'
    })
  }

  async stopProcess(processId: string) {
    const scope = this.taskScope(), runtime = this.state.runtime, profile = this.state.profile
    const key = JSON.stringify([scope, processId])
    const process = this.state.processes.find(row => row.id === processId && row.status === 'running')
    if (this.stopped || this.state.connection !== 'ready' || !runtime || !process || this.state.processStops.has(key)) return
    const connection = this.connectionGeneration
    const selection = this.selectionGeneration
    const request = {}
    this.processStopRequests.set(key, request)
    const ownsRequest = () => {
      const owner = this.runtimeSessions.get(runtime)
      return !this.stopped && connection === this.connectionGeneration && this.processStopRequests.get(key) === request && Boolean(owner && JSON.stringify([owner.profile, owner.id]) === scope)
    }
    this.state.processStops.add(key)
    this.processError(scope, '')
    try {
      const response = await this.gateway.request<unknown>('process.kill', { session_id: runtime, process_id: processId, profile })
      if (!ownsRequest()) return
      const result = response && typeof response === 'object' ? response as Record<string, unknown> : {}
      if (result.status !== 'killed' && result.status !== 'already_exited') throw new Error(typeof result.error === 'string' && result.error || 'Hermes did not confirm the process stopped. Check its status before retrying.')
      this.processRequests.delete(scope)
      const processes = this.state.processesBySession.get(scope) || []
      this.applyProcesses(scope, processes.map(row => row.id === processId ? {
        ...row, status: 'exited', output: (typeof result.output === 'string' ? result.output : row.output).slice(-processOutputLimit),
        exitCode: typeof result.exit_code === 'number' && Number.isFinite(result.exit_code) ? result.exit_code : undefined,
        reason: typeof result.completion_reason === 'string' && result.completion_reason || result.status as string,
      } : row), selection === this.selectionGeneration)
      await this.refreshProcesses()
    } catch (error) {
      if (ownsRequest()) this.processError(scope, error instanceof ConnectionLost
        ? 'The process stop may have reached Hermes. Reconnect to check; it will not be retried automatically.' : errorMessage(error))
    } finally {
      if (this.processStopRequests.get(key) === request) {
        this.processStopRequests.delete(key)
        this.state.processStops.delete(key)
      }
    }
  }

  async answer(request: ServerRequest, result: Record<string, unknown>) {
    if (request.method === 'sudo' && (!this.state.requests.includes(request) || !this.matchesRequest(request))) return
    if (request.method === 'approval') {
      const current = this.state.requests.find(entry => entry.id === request.id && entry.method === 'approval')
      if (!current || typeof result.choice !== 'string' || !approvalChoices(current.params as Approval).includes(result.choice)) return
    }
    await this.action('request.answer', { id: request.id, result, profile: this.state.profile }, response => {
      if (request.method === 'sudo' && !this.state.requests.includes(request)) return
      if ((response as { status: string }).status === 'expired') this.state.error = 'This request expired or was already answered.'
      this.state.requests = this.state.requests.filter(entry => entry.id !== request.id)
      if (request.method === 'approval') {
        this.state.approvals = this.state.approvals.filter(approval => approval.request_id !== request.params.request_id)
      }
    }, request.method === 'sudo' ? 'Unable to confirm the sudo response. Check the pending request before trying again; it will not be retried automatically.' : undefined)
  }

  async approve(approval: Approval, choice: string) {
    const current = this.state.approvals.find(entry => approval.request_id ? entry.request_id === approval.request_id : entry === approval)
    if (!current || !approvalChoices(current).includes(choice) || !approval.request_id && this.state.approvals[0] !== current) return
    await this.action('approval.respond', { session_id: this.state.runtime, profile: this.state.profile, request_id: approval.request_id, choice }, response => {
      if (!(response as { resolved: number }).resolved) this.state.error = 'This approval expired or was already answered.'
      this.state.approvals = this.state.approvals.filter(entry => entry.request_id !== approval.request_id)
      this.state.requests = this.state.requests.filter(entry => entry.params.request_id !== approval.request_id)
    })
  }

  private async action(method: string, params: Record<string, unknown>, apply?: (result: unknown) => void, failureMessage?: string) {
    if (!this.scopeUsable() || this.state.connection !== 'ready' || this.state.actionPending) return
    const generation = this.selectionGeneration
    this.state.actionPending = true
    this.state.error = ''
    try {
      const result = await this.gateway.request(method, params, 300_000)
      if (generation === this.selectionGeneration) apply?.(result)
    } catch (error) {
      if (generation === this.selectionGeneration) this.state.error = failureMessage || errorMessage(error)
    } finally { if (generation === this.selectionGeneration) this.state.actionPending = false }
  }

  async older() {
    if (!this.scopeUsable() || !this.state.hasOlder || this.state.olderLoading || this.state.connection !== 'ready') return
    const generation = this.selectionGeneration
    const connection = this.connectionGeneration
    const id = this.state.selected
    const profile = this.state.profile
    const { endpoint, principal, launchProfile } = this.state
    const ownsHistory = () => !this.stopped && generation === this.selectionGeneration && connection === this.connectionGeneration
      && id === this.state.selected && profile === this.state.profile && endpoint === this.state.endpoint
      && principal === this.state.principal && launchProfile === this.state.launchProfile && this.scopeUsable(profile)
    this.state.olderLoading = true
    try {
      const page = await this.api.history(id, profile, this.state.historyOffset)
      if (!ownsHistory()) return
      if (page.session_id !== id) { await this.open(id, profile); return }
      if (page.profile !== profile) throw new Error('Chat profile changed while loading. Reopen this chat to recover it.')
      const window = await historyWindow(page, (id, profile, offset) => this.api.history(id, profile, offset), ownsHistory, [...this.state.messages])
      if (!window) return
      if (window.error instanceof HttpError && window.error.status === 401) throw window.error
      this.state.messages = mergeHistory(window.messages, this.state.messages)
      this.state.messages = this.restoreProcessResults(this.state.messages, this.taskScope())
      this.state.tasks = anchorFinishedTasks(this.state.tasks, this.state.messages)
      this.taskCache.set(this.taskScope(), this.state.tasks)
      const previous = this.loadedHistory?.scope === this.historyScope() ? this.loadedHistory.window : undefined
      this.loadedHistory = { scope: this.historyScope(), window: {
        ...window, messages: mergeHistory(window.messages, previous?.messages || []),
        rawPositions: new Map([...(previous?.rawPositions || []), ...window.rawPositions]),
      } }
      this.state.historyOffset = window.offset
      this.state.hasOlder = window.hasOlder
      if (window.error) this.state.error = errorMessage(window.error)
    } catch (error) {
      if (ownsHistory() && !this.handleAuth(error)) this.state.error = errorMessage(error)
    } finally { if (ownsHistory()) this.state.olderLoading = false }
  }

  private mutationOwner() {
    const generation = this.selectionGeneration, connection = this.connectionGeneration
    const { selected, profile, endpoint, principal, launchProfile, connection: status } = this.state
    return () => !this.stopped && generation === this.selectionGeneration && connection === this.connectionGeneration
      && this.state.connection === status && selected === this.state.selected && profile === this.state.profile
      && endpoint === this.state.endpoint && principal === this.state.principal && launchProfile === this.state.launchProfile
      && this.scopeUsable(profile)
  }

  async rename(title: string) {
    if (!this.scopeUsable()) return
    const id = this.state.selected
    const current = this.mutationOwner()
    try {
      const result = await this.api.rename(id, title, this.state.profile, current)
      if (!current()) return
      if (this.state.selected === id) this.state.title = result.title || 'Chat'
      await this.refreshSessions()
    } catch (error) { if (current() && !this.handleAuth(error)) this.state.error = errorMessage(error) }
  }

  async deleteSelected() {
    if (!this.scopeUsable()) return
    const id = this.state.selected
    const profile = this.state.profile
    const scope = this.taskScope()
    const current = this.mutationOwner()
    try {
      await this.api.delete(id, profile, current)
      if (!current()) return
      this.processRequests.delete(scope)
      this.processResults.delete(scope)
      this.processVerified.delete(scope)
      this.processRevisions.delete(scope)
      this.invalidateProcessStops(scope)
      this.state.processesBySession.delete(scope)
      this.state.processErrorsBySession.delete(scope)
      for (const [runtime, session] of this.runtimeSessions) {
        if (session.id === id && session.profile === profile) this.runtimeSessions.delete(runtime)
      }
      if (this.state.selected === id && this.state.profile === profile) {
        this.restorePending = false
        this.lastChat.write()
        this.selectionGeneration++
        this.drafts.delete(id)
        this.uncertain.delete(id)
        this.markReplyRead()
        Object.assign(this.state, {
          selected: '', runtime: '', title: 'New chat', messages: [], tasks: [], taskError: '',
          processes: [], processError: '',
          approvals: [], requests: [], draft: '', running: false, uncertain: false,
          activity: '', compressing: false, compressionDetail: '', hasOlder: false,
        })
        this.resetSettings()
        this.location.select('')
        void this.refreshSettings()
      }
      await this.refreshSessions()
    } catch (error) { if (current() && !this.handleAuth(error)) this.state.error = errorMessage(error) }
  }

  private async syncTurnPrompt(anchor: Message, optimistic?: Message) {
    const revision = ++this.promptSyncRevision
    const generation = this.selectionGeneration
    const connection = this.connectionGeneration
    const selected = this.state.selected
    const profile = this.state.profile
    try {
      // Hermes broadcasts turn starts without prompt text; read its durable display row.
      const page = await this.api.history(selected, profile)
      if (this.stopped || generation !== this.selectionGeneration || connection !== this.connectionGeneration || revision !== this.promptSyncRevision || page.session_id !== selected) return
      const index = this.state.messages.findIndex(message => message.key === anchor.key)
      if (index < 0) return
      const row = page.messages.findLast(message => message.role === 'user')
      if (!row || row.display_kind === 'hidden') return
      const prompt = historyMessages({ ...page, messages: [row] })[0]
      if (!prompt) return
      if (this.state.messages.some(message => prompt.rowId !== undefined && message.rowId === prompt.rowId || message.key === prompt.key)) return
      if (optimistic && optimistic.text === prompt.text && this.state.messages.includes(optimistic)) {
        optimistic.rowId = prompt.rowId
        optimistic.kind = prompt.kind
        optimistic.metadata = prompt.metadata
        if (prompt.timestamp !== undefined) optimistic.timestamp = prompt.timestamp
      } else this.state.messages.splice(index, 0, prompt)
    } catch (error) {
      if (!this.stopped && generation === this.selectionGeneration && connection === this.connectionGeneration && revision === this.promptSyncRevision && !this.handleAuth(error)) {
        this.state.error = `Could not sync the incoming message: ${errorMessage(error)}`
      }
    }
  }

  private receiveEvent(event: GatewayEvent) {
    if (event.type === 'gateway.ready') return
    this.observeReply(event)
    if (event.type === 'sessions.changed') { void this.refreshSessions(); return }
    if (this.recovering) { this.buffered.push(event); return }
    const payload = event.payload || {}
    if (event.type === 'session.title' && payload.session_id === this.state.selected && typeof payload.title === 'string') {
      this.state.title = payload.title
      void this.refreshSessions()
    }
    if (!event.session_id) return
    if (event.session_id !== this.state.runtime) {
      const session = this.runtimeSessions.get(event.session_id)
      if (!session) return
      if (event.seq !== undefined) {
        const last = this.sequence.get(event.session_id) || 0
        if (event.seq <= last) return
        this.sequence.set(event.session_id, event.seq)
      }
      const scope = JSON.stringify([session.profile, session.id])
      this.applyProcessEvent(scope, event)
      const previous = this.taskCache.get(scope) || []
      const tasks = taskEvent(previous, event)
      if (tasks !== previous) this.taskCache.set(scope, tasks)
      return
    }
    if (event.seq !== undefined) {
      const last = this.sequence.get(event.session_id) || 0
      if (event.seq <= last) return
      this.sequence.set(event.session_id, event.seq)
    }
    this.applyTaskEvent(event)
    this.applyProcessEvent(this.taskScope(), event)
    switch (event.type) {
      case 'reasoning.delta':
      case 'reasoning.available': {
        if (typeof payload.text !== 'string' || !payload.text.length) break
        const complete = event.type === 'reasoning.available'
        let message = this.state.messages.at(-1)
        const chunk = complete && message?.role === 'assistant'
          ? excludeReplyFromReasoning(payload.text, message.text) : payload.text
        if (!chunk.trim() && complete) { finishReasoning(this.state.messages); break }
        this.clearCompression()
        this.state.activity = ''
        this.state.running = true
        if (message?.role !== 'assistant' || !complete && message.text.trim()) {
          message = { key: `live-${crypto.randomUUID()}`, role: 'assistant', text: '', timestamp: Date.now() / 1000 }
          this.state.messages.push(message)
          message = this.state.messages.at(-1)!
        }
        const previous = excludeReplyFromReasoning(message.reasoning?.text || '', message.text)
        const text = appendReasoning(previous, chunk, complete)
        message.reasoning = { text, active: !complete }
        break
      }
      case 'thinking.delta':
        if (typeof payload.text === 'string') this.state.activity = payload.text
        break
      case 'message.start': {
        finishReasoning(this.state.messages)
        const previous = this.state.messages.at(-1)
        const optimistic = previous?.role === 'user' && previous.rowId === undefined ? previous : undefined
        this.state.running = true
        const anchor: Message = { key: `live-${crypto.randomUUID()}`, role: 'assistant', text: '', timestamp: Date.now() / 1000 }
        this.state.messages.push(anchor)
        void this.syncTurnPrompt(anchor, optimistic)
        break
      }
      case 'message.delta': {
        finishReasoning(this.state.messages)
        this.clearCompression()
        let message = this.state.messages.at(-1)
        if (message?.role !== 'assistant') {
          message = { key: `live-${crypto.randomUUID()}`, role: 'assistant', text: '', timestamp: Date.now() / 1000 }
          this.state.messages.push(message)
          message = this.state.messages.at(-1)!
        }
        message.text += typeof payload.text === 'string' ? payload.text : ''
        this.state.running = true
        break
      }
      case 'message.complete': {
        for (const message of this.state.messages) {
          if (message.reasoning) message.reasoning.text = excludeReplyFromReasoning(message.reasoning.text, message.text)
        }
        finishReasoning(this.state.messages)
        this.clearCompression()
        this.state.running = false
        this.state.activity = ''
        const selected = this.state.selected
        const failure = typeof payload.error === 'string' ? payload.error : ''
        void this.open(selected, this.state.profile).then(() => {
          if (this.state.selected === selected) {
            if (failure) this.state.error = failure
            if (payload.status === 'interrupted') this.state.activity = 'Turn stopped.'
          }
          return this.refreshSessions()
        })
        break
      }
      case 'message.interim':
        finishReasoning(this.state.messages)
        this.clearCompression()
        if (!payload.already_streamed && typeof payload.text === 'string') {
          this.state.messages.push({ key: `interim-${crypto.randomUUID()}`, role: 'assistant', text: payload.text, timestamp: Date.now() / 1000 })
        }
        this.state.messages.push({ key: `live-${crypto.randomUUID()}`, role: 'assistant', text: '', timestamp: Date.now() / 1000 })
        break
      case 'tool.start':
      case 'tool.complete': {
        if (typeof payload.tool_id !== 'string' || !payload.tool_id) break
        if (event.type === 'tool.start') { finishReasoning(this.state.messages); this.clearCompression() }
        const turnStart = this.state.messages.findLastIndex(message => message.role === 'user')
        let message = this.state.messages.slice(turnStart + 1).find(message => message.tool?.id === payload.tool_id)
        if (!message) {
          this.state.messages.push({
            key: `tool-${crypto.randomUUID()}`, role: 'tool', text: '',
            name: typeof payload.name === 'string' ? payload.name : 'Tool',
            tool: { id: payload.tool_id, status: 'running' },
          })
          message = this.state.messages.at(-1)!
        }
        const tool = message.tool!
        if (event.type === 'tool.start' && tool.status === 'completed') break
        if (typeof payload.name === 'string') message.name = payload.name
        if (typeof payload.context === 'string') tool.context = payload.context
        else if (typeof payload.preview === 'string') tool.context = payload.preview
        if (payload.args && typeof payload.args === 'object') tool.args = JSON.stringify(payload.args, null, 2)
        else if (typeof payload.args_text === 'string') tool.args = payload.args_text
        tool.status = event.type === 'tool.start' ? 'running' : 'completed'
        if (event.type === 'tool.complete') {
          message.text = typeof payload.result === 'string' ? payload.result
            : payload.result != null ? JSON.stringify(payload.result, null, 2)
            : typeof payload.result_text === 'string' ? payload.result_text : ''
          if (typeof payload.summary === 'string') tool.summary = payload.summary
          if (typeof payload.duration_s === 'number' && Number.isFinite(payload.duration_s)) tool.duration = payload.duration_s
        } else this.state.running = true
        this.state.activity = ''
        break
      }
      case 'status.update': {
        const compressing = compressionStatus(payload)
        if (compressing !== undefined) {
          if (compressing) finishReasoning(this.state.messages)
          this.state.compressing = compressing
          this.state.compressionDetail = compressing && typeof payload.text === 'string' ? payload.text : ''
        }
        this.state.activity = typeof payload.text === 'string' ? payload.text : ''
        if (payload.kind === 'ready') this.state.activity = ''
        break
      }
      case 'session.info':
        this.applyModelInfo(payload)
        if (typeof payload.running === 'boolean') {
          this.state.running = payload.running
          if (!payload.running) finishReasoning(this.state.messages)
        }
        if (typeof payload.stored_session_id === 'string' && payload.stored_session_id !== this.state.selected) {
          const old = this.state.selected
          this.drafts.set(payload.stored_session_id, this.state.draft)
          if (this.uncertain.has(old)) this.uncertain.add(payload.stored_session_id)
          void this.open(payload.stored_session_id, this.state.profile)
        }
        break
      case 'approval.request': {
        const approval = eventApproval(payload)
        if (!approval) break
        this.state.approvals = [...this.state.approvals.filter(entry => approval.request_id ? entry.request_id !== approval.request_id : Boolean(entry.request_id)), approval]
        break
      }
      case 'request.cancel': {
        const request = this.state.requests.find(entry => entry.id === payload.id)
        const queueId = request?.method === 'approval' ? request.params.request_id : undefined
        this.state.requests = this.state.requests.filter(request => request.id !== payload.id)
        if (queueId) this.state.approvals = this.state.approvals.filter(approval => approval.request_id !== queueId)
        this.state.activity = 'A pending request was withdrawn by Hermes.'
        break
      }
      case 'session.reclaimed':
        finishReasoning(this.state.messages)
        this.clearCompression()
        this.state.error = 'Hermes reclaimed this runtime session. Reconnect to recover it.'
        this.state.connection = 'failed'
        break
      case 'approval.cancelled': {
        const ids = Array.isArray(payload.request_ids) ? payload.request_ids : undefined
        this.state.approvals = this.state.approvals.filter(approval => ids && approval.request_id && !ids.includes(approval.request_id))
        this.state.requests = this.state.requests.filter(request => request.method !== 'approval' || Boolean(ids && request.params.request_id && !ids.includes(request.params.request_id)))
        this.state.activity = 'Pending approvals were cancelled by Hermes.'
        break
      }
      case 'error': finishReasoning(this.state.messages); this.clearCompression(); this.state.error = typeof payload.message === 'string' ? payload.message : 'Hermes reported an error.'; break
    }
  }

  private rememberReasoning() {
    if (!this.state.selected || !this.state.messages.some(message => message.reasoning?.text)) return
    this.reasoningCache.set(JSON.stringify([this.state.selected, this.state.profile]), this.state.messages.map(message => ({
      ...message, ...(message.reasoning ? { reasoning: { text: message.reasoning.text, active: false } } : {}),
    })))
  }

  private clearCompression() {
    if (this.state.compressing) this.state.activity = ''
    this.state.compressing = false
    this.state.compressionDetail = ''
  }

  private matchesRequest(request: ServerRequest) {
    return [request.params.session_id, request.params.gateway_session_id].some(id => id === this.state.runtime || id === this.state.selected)
  }

  private addRequest(request: ServerRequest) {
    this.state.requests = [...this.state.requests.filter(entry => entry.id !== request.id), request]
  }

  private handleAuth(error: unknown): boolean {
    if (!(error instanceof HttpError) || error.status !== 401) return false
    this.clearCompression()
    clearTimeout(this.retryTimer)
    clearInterval(this.activeTimer)
    this.connectionGeneration++
    this.resetListRequest()
    this.selectionGeneration++
    this.gateway.close()
    this.state.connection = 'expired'
    this.state.identity = ''
    this.state.error = 'Your Hermes login has expired. Sign in to continue.'
    return true
  }
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Unable to reach Hermes.'
}
