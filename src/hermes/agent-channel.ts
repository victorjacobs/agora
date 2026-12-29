import { markRaw, reactive } from 'vue'
import { ChatClient, initialState } from './chat'
import { isPdfAttachment } from './attachments'
import { HermesApi } from './api'
import { Gateway } from './gateway'
import { slashCommand } from './commands'
import { conversationTurns, historyMessages } from './transcript'
import type { ModelChoice } from './settings'
import type { HistoryPage, Message, SessionRow } from './types'

type ReadingObservation = { reading: boolean; acknowledgement?: number }
export type AgentClient = Pick<ChatClient, keyof ChatClient>
export interface AgentEntry { id: string; order: number; created: number; ask?: string; rootKey?: string; title?: string; updated?: number; latestReplyId?: number; readThrough?: number; cachedAt?: number; replyCount?: number; unread?: boolean; unreadKey?: string; error?: string }
type Metadata = { preparedSessions?: boolean; modelPreference?: ModelChoice | null; scope: string; principal: string; profile: string; entries: unknown[]; hasMore: boolean; summaryCache?: boolean; summaryPending?: boolean }
type EntryMetadata = Omit<Metadata, 'entries' | 'hasMore'> & { entry: unknown }
// Slack-style replies are visible user/assistant turns after the initial ask,
// not raw rows, tool calls, reasoning-only turns or system notices.
function visibleReplies(messages: Message[]) {
  return Math.max(0, conversationTurns(messages, false).filter(turn =>
    (turn.role === 'user' || turn.role === 'assistant') && turn.blocks.some(block =>
      block.kind === 'text' && !['async_delegation_complete', 'process_complete', 'slash_command', 'hidden'].includes(block.message.kind || '') && !block.message.tool &&
      (block.message.text.trim() || block.message.images?.length),
    ),
  ).length - 1)
}
export function agentReplyCount(entry: AgentEntry, state?: ReturnType<typeof initialState>): number | undefined {
  if (!state || ['connecting', 'recovering'].includes(state.connection) || !state.selected && !state.messages.length) return entry.replyCount
  const first = state.messages.find(message => message.role === 'user' && !message.kind)
  if (state.hasOlder || !first || (state.historyOffset === 0 && first.key !== entry.rootKey && entry.cachedAt === undefined)) return entry.cachedAt === undefined ? undefined : entry.replyCount
  return visibleReplies(state.messages)
}
export function agentChannelState() {
  return { searchQuery: '', searchLoading: false, searchError: '', searchLimited: false, searchMatches: [] as SessionRow[], modelPreference: undefined as ModelChoice | null | undefined, modelReady: false, modelRestoring: false, modelError: '', modelSaving: false, entries: [] as AgentEntry[], memberIds: new Set<string>(), membershipError: '', summaryCache: false, root: undefined as AgentClient | undefined, selected: '', threads: new Map<string, AgentClient>(), enabled: false, loaded: false, loading: false, busy: false, hasMore: false, error: '', recoveryKind: '' as '' | 'mapping' | 'unknown' | 'unsent', recovery: undefined as AgentClient | undefined }
}
export type AgentChannelState = ReturnType<typeof agentChannelState>
function reference(value: unknown): AgentEntry {
  const row = value as AgentEntry | null
  if (!row || typeof row.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(row.id) || !Number.isSafeInteger(row.order) || row.order <= 0 || !Number.isSafeInteger(row.created) || row.created < 0) throw new Error('Agent metadata response is invalid. Refresh before continuing.')
  return { id: row.id, order: row.order, created: row.created }
}
function cachedReference(value: unknown, cache: boolean): AgentEntry {
  const entry = reference(value)
  if (!cache) return entry
  const row = value as Record<string, unknown>
  const fields = ['ask', 'rootKey', 'title', 'updated', 'replyCount', 'latestReplyId', 'readThrough', 'unread', 'unreadKey', 'cachedAt']
  if (!fields.some(field => field in row)) return entry
  const durable = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0
  for (const field of fields) {
    if (!(field in row)) continue
    const value = row[field]
    const valid = field === 'ask' ? typeof value === 'string' && Boolean(value.trim()) && value.length <= 16_384
      : field === 'title' ? typeof value === 'string' && value.length <= 512
      : field === 'unread' ? typeof value === 'boolean'
      : field === 'unreadKey' || field === 'rootKey' ? value === undefined || typeof value === 'string' && /^row-\d+$/.test(value) && durable(Number(value.slice(4)))
      : field === 'replyCount' ? value === null || durable(value) : durable(value)
    if (!valid) throw new Error('Agent summary response is invalid.')
    Object.assign(entry, { [field]: field === 'replyCount' && value === null ? undefined : value })
  }
  return entry
}
function modelPreference(value: unknown): ModelChoice | null | undefined {
  if (value === undefined || value === null) return value
  const choice = value as ModelChoice
  if (!choice || typeof choice !== 'object' || Array.isArray(choice) || Object.keys(choice).length !== 2 || [choice.model, choice.provider].some(token => typeof token !== 'string' || !token || token.length > 512 || /[\s\u0000-\u001f\u007f]/u.test(token) || token.startsWith('--'))) throw new Error('Saved model preference is invalid. Retry refresh or pick a model.')
  return { model: choice.model, provider: choice.provider }
}
export class AgentChannel {
  private preparedPersistence = false
  private preparing = new Map<string, Promise<void>>()
  private localPrepared = new Set<string>()
  private modelPersistence = false
  private modelLocalChoice = false
  private requestedModel?: ModelChoice
  private restoringModel?: { client: AgentClient; choice: ModelChoice }
  private modelRevision = 0
  private modelRestore = 0
  // Dispatched saves can still commit after disposal; later generations must queue behind them.
  private modelWrites: Promise<void> = Promise.resolve()
  private modelSaveFailed = false
  private key = ''
  private profile = ''
  private principal = ''
  private endpoint = ''
  private generation = 0
  private read = 0
  private opening = 0
  private enabling?: Promise<void>
  private failedRoot?: AgentClient
  private recoveryDraft?: { draft: string; images: ReturnType<typeof initialState>['images']; prompt?: string }
  private reading = ''
  private acknowledgements = new Map<string, number>()
  private pendingReplies = new Map<string, number>()
  private summaryTimer?: ReturnType<typeof setTimeout>
  private summaryPolls = 0
  private cacheRefreshes = new Map<string, Array<() => void>>()
  private refreshingCache = false
  private readWatermarks = new Map<string, number>()
  private persistedReads = new Map<string, number>()
  private writingReads = new Set<string>()
  private replyBaselines = new Map<string, number>()
  private previewing = new Set<string>()
  private invalidatedPreviews = new Map<string, ReadingObservation>()
  private checkingMembership = new Set<string>()
  private searchRevision = 0
  private searchTimer?: ReturnType<typeof setTimeout>
  private previews: Array<{ id: string; generation: number; refresh: boolean; observation: ReadingObservation; resolve: () => void }> = []
  private drafts = new Map<string, { draft: string; images: ReturnType<typeof initialState>['images'] }>()
  onChange: () => void = () => {}

  constructor(public state: AgentChannelState, private api = new HermesApi(), private make: () => AgentClient = () => {
    const state = reactive(initialState())
    return markRaw(new ChatClient(state, new HermesApi(), new Gateway(), { origin: window.location.origin, selected: () => '', select: () => {} }, { isolated: true, expectedScope: { endpoint: this.endpoint, principal: this.principal, profile: this.profile }, detailsActive: () => this.state.enabled && this.state.selected === state.selected }))
  }) {}
  scope(endpoint: string, principal: string, profile: string) {
    const key = endpoint && principal && principal !== 'dashboard' && profile ? JSON.stringify([endpoint, principal, profile]) : ''
    if (key === this.key) return
    this.dispose()
    this.key = key; this.profile = profile; this.principal = principal; this.endpoint = endpoint
  }
  private current(generation: number) { return generation === this.generation && Boolean(this.key) }
  private path() { return `/api/agora/agent?profile=${encodeURIComponent(this.profile)}` }
  private assertClient(client: AgentClient) {
    if (client.state.principal !== this.principal || client.state.endpoint !== this.endpoint || client.state.launchProfile !== this.profile || client.state.profile !== this.profile) throw new Error('Authenticated Hermes scope changed. Reopen Agent view before sending.')
  }
  private metadataEntries(result: Metadata) {
    if (result.scope !== this.key || result.principal !== this.principal || result.profile !== this.profile || !Array.isArray(result.entries) || result.entries.length > 40 || typeof result.hasMore !== 'boolean' || (result.summaryCache !== undefined && typeof result.summaryCache !== 'boolean') || (result.summaryCache === true && typeof result.summaryPending !== 'boolean')) throw new Error('Agent metadata response is invalid.')
    const entries = result.entries.map(row => cachedReference(row, result.summaryCache === true))
    if (new Set(entries.map(entry => entry.id)).size !== entries.length) throw new Error('Agent metadata contains duplicate entries.')
    return entries
  }
  private followSummaries(pending: boolean) {
    if (!pending) {
      clearTimeout(this.summaryTimer); this.summaryTimer = undefined; this.summaryPolls = 0
      return
    }
    if (this.summaryTimer !== undefined || this.summaryPolls >= 20) return
    const generation = this.generation
    this.summaryTimer = setTimeout(() => {
      this.summaryTimer = undefined
      if (!this.current(generation)) return
      this.summaryPolls++
      void this.refresh()
    }, 1500)
  }
  private queueCacheRefresh(id: string): Promise<void> {
    if (!this.key || !this.state.entries.some(entry => entry.id === id)) return Promise.resolve()
    const promise = new Promise<void>(resolve => {
      const waiting = this.cacheRefreshes.get(id) || []
      waiting.push(resolve); this.cacheRefreshes.set(id, waiting)
    })
    if (!this.refreshingCache) void this.refreshCache()
    return promise
  }
  private async refreshCache() {
    const generation = this.generation
    this.refreshingCache = true
    await Promise.resolve()
    try {
      while (this.current(generation) && this.cacheRefreshes.size) {
        const batch = [...this.cacheRefreshes].slice(0, 40)
        batch.forEach(([id]) => this.cacheRefreshes.delete(id))
        try {
          const ids = batch.map(([id]) => id)
          const result = await this.api.request<Metadata>(this.path(), { method: 'POST', body: JSON.stringify({ scope: this.key, action: 'refresh', ids }) })
          if (!this.current(generation)) return
          const entries = this.metadataEntries(result)
          if (result.summaryCache !== true || result.hasMore !== false || entries.some(entry => !ids.includes(entry.id))) throw new Error('Invalid Agent refresh response.')
          entries.forEach(entry => this.mergeEntry(entry))
          this.summaryPolls = 0
          this.followSummaries(result.summaryPending === true)
          await this.refresh()
        } catch {
          if (this.current(generation)) this.state.error = 'Agent summaries unavailable. Retry refresh.'
        } finally { batch.forEach(([, waiting]) => waiting.forEach(resolve => resolve())) }
      }
    } finally { if (this.current(generation)) this.refreshingCache = false }
  }
  private mergeEntry(incoming: AgentEntry): AgentEntry {
    const old = this.state.entries.find(entry => entry.id === incoming.id)
    if (incoming.cachedAt === undefined && incoming.readThrough === undefined) return old ? Object.assign(old, incoming) : incoming
    const id = incoming.id
    this.persistedReads.set(id, Math.max(this.persistedReads.get(id) || 0, incoming.readThrough || 0))
    const watermark = Math.max(this.readWatermarks.get(id) || 0, this.persistedReads.get(id) || 0, old?.readThrough || 0)
    this.readWatermarks.set(id, watermark)
    // Receipt responses and concurrent snapshots may contain an older summary.
    const stale = old?.cachedAt !== undefined && (incoming.cachedAt === undefined || incoming.cachedAt < old.cachedAt || incoming.latestReplyId! < (old.latestReplyId || 0))
    const entry = stale ? old! : old ? Object.assign(old, incoming) : incoming
    entry.readThrough = watermark
    const pendingReply = this.pendingReplies.get(id)
    if (pendingReply !== undefined && (entry.latestReplyId || 0) > pendingReply) this.pendingReplies.delete(id)
    if (this.pendingReplies.has(id)) entry.unread = true
    else if ((entry.latestReplyId || 0) <= watermark) { entry.unread = false; entry.unreadKey = undefined }
    if (this.isReading(id)) this.setReading(id)
    return entry
  }
  private async persistRead(id: string) {
    if (!this.key || !this.state.summaryCache || this.writingReads.has(id) || (this.readWatermarks.get(id) || 0) <= (this.persistedReads.get(id) || 0)) return
    const generation = this.generation
    this.writingReads.add(id)
    let succeeded = false
    try {
      await Promise.resolve()
      if (!this.current(generation)) return
      const readThrough = this.readWatermarks.get(id) || 0
      const result = await this.api.request<EntryMetadata>(this.path(), { method: 'POST', body: JSON.stringify({ scope: this.key, action: 'read', id, readThrough }) })
      if (!this.current(generation)) return
      const entry = cachedReference(result.entry, true)
      if (result.scope !== this.key || result.principal !== this.principal || result.profile !== this.profile || result.summaryCache !== true || entry.id !== id || entry.readThrough === undefined || entry.readThrough < readThrough) throw new Error('Invalid read receipt.')
      this.mergeEntry(entry).error = ''
      succeeded = true
    } catch {
      if (this.current(generation)) {
        const entry = this.state.entries.find(entry => entry.id === id)
        if (entry) entry.error = 'Read status not saved. Reopen the thread to retry.'
      }
    } finally {
      if (this.current(generation)) {
        this.writingReads.delete(id)
        if (succeeded) void this.persistRead(id)
      }
    }
  }
  private async prepare(client: AgentClient): Promise<void> {
    if (!client.state.selected) return
    this.assertClient(client)
    const id = client.state.selected
    this.localPrepared.add(id)
    await this.prepareId(id)
  }
  private async prepareId(id: string): Promise<void> {
    if (!this.preparedPersistence) return
    const generation = this.generation
    if (this.state.memberIds.has(id) || this.state.entries.some(entry => entry.id === id)) return
    const pending = this.preparing.get(id)
    if (pending) return pending
    const operation = (async () => {
      const result = await this.api.request<{ scope: string; principal: string; profile: string; id: string; prepared: boolean }>(this.path(), { method: 'POST', body: JSON.stringify({ scope: this.key, action: 'prepare', id }) })
      if (!this.current(generation)) return
      if (result.scope !== this.key || result.principal !== this.principal || result.profile !== this.profile || result.id !== id || typeof result.prepared !== 'boolean') throw new Error('Agent chat ownership was not confirmed. Retry before sending.')
      if (result.prepared) this.state.memberIds.add(id)
      this.state.membershipError = ''
    })()
    this.preparing.set(id, operation)
    try { await operation } finally { if (this.current(generation)) this.preparing.delete(id) }
  }
  private async installRoot(client: AgentClient) {
    this.state.root = client
    this.state.modelReady = false
    const generation = this.generation
    const owns = () => this.current(generation) && this.state.root === client
    let previousModel: { ready: boolean; model: string; provider: string; error: string } | undefined
    client.onModelRequested = choice => {
      if (!owns()) return
      previousModel = { ready: this.state.modelReady, model: client.state.model, provider: client.state.provider, error: this.state.modelError }
      const restoring = this.restoringModel
      if (restoring?.client === client && restoring.choice.model === choice.model && restoring.choice.provider === choice.provider) return
      this.requestedModel = { ...choice }
      this.modelRevision++; this.modelRestore++
      this.state.modelRestoring = false
      this.state.modelReady = false
      this.state.modelError = 'Model change not confirmed. Retry or pick an available model.'
    }
    client.onModelCancelled = () => {
      if (!owns()) return
      try { this.assertClient(client) } catch { return }
      this.modelRevision++; this.modelRestore++
      this.requestedModel = undefined
      this.state.modelRestoring = false
      this.state.modelReady = Boolean(previousModel?.ready && previousModel.model === client.state.model && previousModel.provider === client.state.provider)
      this.state.modelError = this.state.modelReady ? previousModel!.error : 'Pick a model before sending.'
      if (this.state.modelReady && this.state.modelPreference?.model === client.state.model && this.state.modelPreference.provider === client.state.provider) void this.saveModelPreference(this.state.modelPreference)
    }
    client.onSessionPrepared = async () => {
      if (!owns()) return
      try { await this.prepare(client) } catch {
        if (owns()) this.state.membershipError = 'Agent chat ownership not saved. Retry before sending.'
      }
    }
    client.onModelApplied = async choice => {
      if (!owns()) return
      try { this.assertClient(client); modelPreference(choice) } catch { return }
      this.modelRevision++
      this.state.modelReady = true
      this.modelLocalChoice = true
      this.requestedModel = undefined
      this.state.modelPreference = { ...choice }
      this.state.modelError = ''
      if (this.preparedPersistence) await client.onSessionPrepared()
      if (!owns()) return
      void this.saveModelPreference(choice)
    }
    await this.restoreModelPreference()
  }
  private saveModelPreference(choice: ModelChoice) {
    const generation = this.generation, revision = this.modelRevision, scope = this.key, path = this.path()
    const current = () => this.current(generation) && revision === this.modelRevision
    const operation = this.modelWrites.then(async () => {
      if (!current()) return
      if (!this.modelPersistence) {
        this.modelSaveFailed = true
        this.state.modelError = 'Model preference not saved. Update the Agora bridge to remember it next launch.'
        return
      }
      this.state.modelSaving = true
      try {
        const result = await this.api.request<{ scope: string; principal: string; profile: string; modelPreference?: ModelChoice | null }>(path, { method: 'POST', body: JSON.stringify({ scope, action: 'model', ...choice }) })
        if (!current()) return
        const saved = modelPreference(result.modelPreference)
        if (result.scope !== scope || result.principal !== this.principal || result.profile !== this.profile || saved?.model !== choice.model || saved.provider !== choice.provider) throw new Error('Invalid model preference acknowledgement.')
        this.modelSaveFailed = false
        this.state.modelError = ''
      } catch {
        if (current()) { this.modelSaveFailed = true; this.state.modelError = 'Model preference not saved. Retry to remember it next launch.' }
      } finally { if (this.current(generation)) this.state.modelSaving = false }
    })
    this.modelWrites = operation
    return operation
  }
  async retryModelPreference() {
    if (this.state.modelReady && this.modelSaveFailed && this.state.modelPreference) return this.saveModelPreference(this.state.modelPreference)
    return this.restoreModelPreference()
  }
  private async restoreModelPreference() {
    const client = this.state.root
    if (!client || this.state.modelRestoring || client.state.settingsPending) return
    const generation = this.generation, restore = ++this.modelRestore
    const owns = () => this.current(generation) && this.state.root === client
    const choice = this.requestedModel || this.state.modelPreference
    if (!choice) { this.state.modelReady = true; return }
    this.state.modelReady = false; this.state.modelRestoring = true; this.state.modelError = ''
    try {
      this.assertClient(client)
      await client.refreshSettings()
      if (!owns() || restore !== this.modelRestore) return
      this.assertClient(client)
      if (client.state.settingsError) throw new Error('Model choices unavailable. Retry or pick an available model.')
      const provider = client.state.modelProviders.find(provider => provider.slug === choice.provider)
      if (!provider?.models.includes(choice.model) || provider.authenticated === false || provider.unavailable_models?.includes(choice.model)) throw new Error('Saved model unavailable. Retry or pick an available model.')
      const request = { client, choice }
      this.restoringModel = request
      try { await client.chooseModel(choice) }
      finally { if (this.restoringModel === request) this.restoringModel = undefined }
      if (!owns()) return
      if (!this.state.modelReady) this.state.modelError = client.state.modelConfirmation ? 'Confirm the saved model below, or pick another model.' : 'Saved model not applied. Retry or pick an available model.'
    } catch (error) {
      if (owns() && restore === this.modelRestore) this.state.modelError = error instanceof Error ? error.message : 'Saved model unavailable. Retry or pick another model.'
    } finally { if (owns() && restore === this.modelRestore) this.state.modelRestoring = false }
  }
  private async create(root = false, draft?: { draft: string; images: ReturnType<typeof initialState>['images'] }) {
    const client = this.make()
    if (root) {
      // Replace an existing owner before awaiting connection, without changing cold-start feed layout.
      if (draft) { client.state.draft = draft.draft; client.state.images = [...draft.images] }
      if (this.state.root) this.state.root = client
      this.failedRoot = undefined
      this.state.modelReady = false
      this.state.modelRestoring = false
      this.state.modelError = ''
      this.requestedModel = undefined
      this.modelRestore++
    }
    const generation = this.generation
    client.onReply = session => {
      if (!this.current(generation) || (session.profile || this.profile) !== this.profile) return
      try { this.assertClient(client) } catch { return }
      if (this.state.threads.get(session.id) !== client && !([this.state.root, this.state.recovery].includes(client) && client.state.selected === session.id)) return
      const entry = this.state.entries.find(entry => entry.id === session.id)
      if (entry) {
        if (!this.isReading(entry.id)) {
          entry.unread = true
          if (this.state.summaryCache) this.pendingReplies.set(entry.id, Math.max(entry.latestReplyId || 0, entry.readThrough || 0))
        } else if (this.state.summaryCache) this.setReading(entry.id)
        if (this.previewing.has(entry.id)) this.invalidatedPreviews.set(entry.id, this.readingObservation(entry.id))
        else void this.preview(entry.id, true)
      }
      this.onChange()
    }
    try {
      await client.start(this.profile)
      if (!this.current(generation)) { client.dispose(); return client }
      this.assertClient(client)
      if (client.state.connection !== 'ready') throw new Error(client.state.error || 'Connect to Hermes before opening Agent view.')
    } catch (error) {
      client.dispose()
      if (root && this.current(generation) && this.state.root === client) {
        this.failedRoot = client
        client.state.connection = 'failed'
      }
      throw error
    }
    return client
  }
  async enable() {
    this.state.enabled = true
    if (this.enabling) return this.enabling
    const operation = this.enableRoot()
    this.enabling = operation
    try { await operation } finally { if (this.enabling === operation) this.enabling = undefined }
  }
  private async enableRoot() {
    if (!this.key) { this.state.error = 'Agent view requires a verified Hermes login and profile.'; return }
    const generation = this.generation
    await this.refresh()
    if (!this.current(generation) || !this.state.loaded || this.state.busy || this.state.recovery || this.state.root && this.state.root !== this.failedRoot) return
    const draft = this.failedRoot?.state
    try {
      const root = await this.create(true, draft)
      if (!this.current(generation)) { root.dispose(); return }
      await this.installRoot(root)
    } catch (error) { if (this.current(generation)) this.state.error = error instanceof Error ? error.message : 'Agent connection unavailable.' }
  }

  isMember(session: Pick<SessionRow, 'id' | 'profile'>) {
    if (!this.key || !this.state.enabled || (session.profile || this.profile) !== this.profile) return false
    if (this.localPrepared.has(session.id) || this.state.memberIds.has(session.id) || this.state.entries.some(entry => entry.id === session.id)) return true
    return [this.state.root, this.state.recovery].some(client => {
      if (!client || !session.id || client.state.selected !== session.id) return false
      try { this.assertClient(client); return true } catch { return false }
    })
  }
  async syncMembership(sessions: SessionRow[]) {
    if (!this.key || !this.state.enabled) return
    const generation = this.generation
    const ids = [...new Set(sessions.filter(session => (session.profile || this.profile) === this.profile && !this.isMember(session) && !this.checkingMembership.has(session.id)).map(session => session.id))]
    ids.forEach(id => this.checkingMembership.add(id))
    try {
      for (const client of new Set([this.state.root, this.state.recovery])) {
        if (!this.current(generation) || !this.state.enabled) return
        if (client) {
          this.assertClient(client)
          if (client.state.selected) this.localPrepared.add(client.state.selected)
        }
      }
      for (const id of this.localPrepared) {
        if (!this.current(generation) || !this.state.enabled) return
        await this.prepareId(id)
      }
      if (!this.current(generation) || !this.state.enabled) return
      this.state.membershipError = ''
      for (let offset = 0; offset < ids.length; offset += 40) {
        if (!this.current(generation) || !this.state.enabled) return
        const batch = ids.slice(offset, offset + 40)
        const query = batch.map(id => `&id=${encodeURIComponent(id)}`).join('')
        const result = await this.api.request<{ scope: string; principal: string; profile: string; entries: unknown[]; preparedIds?: unknown; hasMore: boolean }>(this.path() + query)
        if (!this.current(generation) || !this.state.enabled) return
        const { entries, prepared } = this.checkedMembership(result, batch)
        const members = [...entries.map(entry => entry.id), ...prepared]
        members.forEach(id => this.state.memberIds.add(id))
        this.state.membershipError = ''
      }
    } catch {
      if (this.current(generation)) this.state.membershipError = 'Could not separate Agent chats. Other chats remain accessible.'
    } finally {
      if (this.current(generation)) ids.forEach(id => this.checkingMembership.delete(id))
    }
  }
  private checkedMembership(result: { scope: string; principal: string; profile: string; entries: unknown[]; preparedIds?: unknown; hasMore: boolean }, batch: string[]) {
    if (result.scope !== this.key || result.principal !== this.principal || result.profile !== this.profile || !Array.isArray(result.entries) || result.entries.length > batch.length || result.hasMore !== false) throw new Error('Invalid Agent membership lookup.')
    const entries = result.entries.map(reference)
    const prepared = result.preparedIds === undefined ? [] : result.preparedIds
    if (!Array.isArray(prepared) || prepared.length > batch.length || prepared.some(id => typeof id !== 'string' || !batch.includes(id))) throw new Error('Invalid Agent prepared membership lookup.')
    const members = [...entries.map(entry => entry.id), ...prepared as string[]]
    if (new Set(members).size !== members.length || entries.some(entry => !batch.includes(entry.id))) throw new Error('Invalid Agent membership lookup.')
    return { entries, prepared: prepared as string[] }
  }
  searchResults(): SessionRow[] {
    if (!this.key || !this.state.enabled) return []
    const query = this.state.searchQuery.trim().toLocaleLowerCase()
    const loaded = this.state.entries.filter(entry => !query || [entry.ask, entry.title, entry.id].some(value => value?.toLocaleLowerCase().includes(query)))
      .map(entry => ({ id: entry.id, profile: this.profile, title: entry.ask || entry.title }))
    const seen = new Set<string>()
    return [...loaded, ...this.state.searchMatches].filter(row => !seen.has(row.id) && Boolean(seen.add(row.id)))
  }
  searchConversations(query: string) {
    clearTimeout(this.searchTimer)
    const revision = ++this.searchRevision
    this.state.searchQuery = query
    this.state.searchMatches = []; this.state.searchError = ''; this.state.searchLimited = false
    this.state.searchLoading = Boolean(query.trim()) && this.state.enabled
    if (!this.key || !this.state.enabled || !query.trim()) return
    this.searchTimer = setTimeout(() => { void this.fetchSearch(query.trim(), revision) }, 250)
  }
  private async fetchSearch(query: string, revision: number) {
    const generation = this.generation
    const owns = () => this.current(generation) && this.state.enabled && revision === this.searchRevision
    try {
      const result = await this.api.searchSessions(query, this.profile)
      if (!owns()) return
      if (!Array.isArray(result.results) || result.results.length > 100) throw new Error('Invalid search response.')
      const rows = [...new Map(result.results.filter(row => row && typeof row.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(row.id) && (!row.profile || row.profile === this.profile) && !['cron', 'subagent'].includes(row.source || '')).map(row => [row.id, row])).values()]
      const accepted = new Set<string>()
      // Positive accepted membership, never the broader prepared/member exclusion cache.
      // The native search is capped at 100; no feed or transcript crawl is needed.
      for (let offset = 0; offset < rows.length; offset += 40) {
        if (!owns()) return
        const ids = rows.slice(offset, offset + 40).map(row => row.id)
        const response = await this.api.request<Metadata & { preparedIds?: unknown }>(this.path() + ids.map(id => `&id=${encodeURIComponent(id)}`).join(''))
        if (!owns()) return
        this.checkedMembership(response, ids).entries.forEach(entry => accepted.add(entry.id))
      }
      this.state.searchMatches = rows.filter(row => accepted.has(row.id)).map(row => ({ ...row, profile: this.profile }))
      this.state.searchLimited = result.results.length >= 100
    } catch {
      if (owns()) this.state.searchError = 'Could not search Agent threads. Try again.'
    } finally { if (owns()) this.state.searchLoading = false }
  }
  async refresh(more = false) {
    if (!this.key || this.state.loading) return
    const generation = this.generation, read = ++this.read, modelRevision = this.modelRevision
    this.state.loading = true
    try {
      const before = more ? this.state.entries[0]?.order || 0 : 0
      const result = await this.api.request<Metadata>(`${this.path()}&before=${before}`)
      if (!this.current(generation) || read !== this.read) return
      const entries = this.metadataEntries(result)
      this.preparedPersistence = result.preparedSessions === true
      this.modelPersistence = result.modelPreference !== undefined
      if (!this.modelLocalChoice && modelRevision === this.modelRevision) {
        this.state.modelPreference = modelPreference(result.modelPreference)
      }
      if (entries.some((entry, index) => (index > 0 && entry.order <= entries[index - 1]!.order) || (before > 0 && entry.order >= before)) || new Set(entries.map(entry => entry.id)).size !== entries.length) throw new Error('Agent metadata order is invalid.')
      const merged = entries.map(entry => this.mergeEntry(entry))
      // A refresh of page one must not drop already loaded pages or locally acknowledged roots.
      this.state.entries = [...new Map([...this.state.entries, ...merged].map(entry => [entry.id, entry])).values()].sort((a, b) => a.order - b.order)
      this.state.hasMore = more || this.state.entries.length <= 40 ? result.hasMore : this.state.hasMore
      this.state.summaryCache = result.summaryCache === true
      this.followSummaries(result.summaryPending === true)
      this.state.loaded = true; this.state.error = this.state.recovery ? this.state.error : ''
    } catch (error) { if (this.current(generation)) this.state.error = error instanceof Error ? error.message : 'Agent metadata is unavailable.' }
    finally { if (this.current(generation) && read === this.read) this.state.loading = false }
  }
  async launch(onMapped?: (id: string) => void) {
    const root = this.state.root
    if (!root || !this.state.modelReady || this.state.modelRestoring || this.state.busy || this.state.recovery || !this.state.loaded || (!root.state.draft.trim() && !root.state.images.length) || root.state.settingsPending || root.state.modelConfirmation || root.state.connection !== 'ready') return
    if (slashCommand(root.state.draft.trim())) { this.state.error = 'Run slash commands in a chat or thread. Your root draft is retained.'; return }
    const generation = this.generation, opening = this.opening, draft = root.state.draft, images = root.state.images
    this.state.busy = true; this.state.error = ''
    let started = false, mapped = false
    let submittedPrompt: string | undefined
    try {
      this.assertClient(root)
      const verified = await this.api.request<{ scope: string; principal: string; profile: string }>(this.path())
      if (!this.current(generation)) return
      if (verified.scope !== this.key || verified.principal !== this.principal || verified.profile !== this.profile) throw new Error('Authenticated Hermes scope changed. Reopen Agent view before sending.')
      if (!this.state.modelReady || this.state.modelRestoring || root.state.settingsPending || root.state.modelConfirmation) return
      started = true
      if (!root.state.runtime) {
        await root.newChat()
        if (!this.current(generation)) return
        root.state.draft = draft; root.state.images = images
      }
      if (!root.state.selected || !root.state.runtime || root.state.connection !== 'ready' || root.state.error) throw new Error(root.state.error || 'Chat creation outcome is unknown. Check classic history before creating another ask.')
      this.assertClient(root)
      await this.prepare(root)
      if (!this.current(generation)) return
      this.assertClient(root)
      await root.send()
      submittedPrompt = root.state.messages.findLast(message => message.role === 'user' && message.key.startsWith('submitted-'))?.text
      if (!this.current(generation)) return
      await this.prepare(root)
      if (!this.current(generation)) return
      if (root.state.submission !== 'accepted') throw new Error(root.state.submission === 'unknown' ? 'Prompt outcome is unknown. Open the chat and check before sending again.' : root.state.error || 'Hermes did not accept the ask. Open the chat to recover.')
      this.replyBaselines.set(root.state.selected, 0)
      this.state.threads.set(root.state.selected, root)
      await this.map(root, generation, draft.trim() || images.filter(isPdfAttachment).map(file => file.name).join(', '))
      if (!this.current(generation)) return
      mapped = true
      if (opening === this.opening) onMapped?.(root.state.selected)
      const next = await this.create(true)
      if (!this.current(generation)) { next.dispose(); return }
      await this.installRoot(next)
      if (!this.current(generation)) return
      this.onChange()
    } catch (error) {
      if (!this.current(generation)) return
      if (started && !mapped) {
        this.state.recovery = root
        this.state.recoveryKind = root.state.submission === 'accepted' ? 'mapping' : root.state.submission === 'unknown' ? 'unknown' : 'unsent'
        this.recoveryDraft = { draft, images: [...images], prompt: submittedPrompt }
        if (this.state.recoveryKind === 'unsent') { root.state.draft = draft; root.state.images = [...images] }
      }
      this.state.error = error instanceof Error ? error.message : 'The ask needs recovery. It was not retried.'
      this.onChange()
    } finally { if (this.current(generation)) this.state.busy = false }
  }
  private async map(client: AgentClient, generation: number, rootAsk?: string) {
    const result = await this.api.request<EntryMetadata>(this.path(), { method: 'POST', body: JSON.stringify({ id: client.state.selected, scope: this.key }) })
    if (!this.current(generation)) return
    const entry = cachedReference(result.entry, result.summaryCache === true)
    if (result.scope !== this.key || result.principal !== this.principal || result.profile !== this.profile || entry.id !== client.state.selected) throw new Error('Agent membership was not confirmed. The real chat remains in classic history.')
    if (this.state.entries.some(row => row.id !== entry.id && row.order === entry.order)) throw new Error('Agent membership order was not confirmed.')
    const merged = this.mergeEntry(entry)
    if (!this.state.entries.some(row => row.id === entry.id)) {
      if (rootAsk !== undefined) {
        merged.ask = rootAsk.trim() || 'Image'
        merged.rootKey = client.state.messages.find(message => message.role === 'user' && !message.kind)?.key
      }
      this.state.entries.push(merged)
    }
    if (result.summaryCache === true) this.state.summaryCache = true
    if (result.summaryPending !== undefined) this.followSummaries(result.summaryPending === true)
    this.state.entries.sort((a, b) => a.order - b.order)
  }
  async recoverMapping() {
    const client = this.state.recovery
    if (!client || !client.state.selected || this.state.busy || !['mapping', 'unknown'].includes(this.state.recoveryKind)) return
    const generation = this.generation
    this.state.busy = true
    try {
      if (this.state.recoveryKind === 'unknown') {
        const page = await this.api.request<HistoryPage>(`/api/sessions/${encodeURIComponent(client.state.selected)}/messages?profile=${encodeURIComponent(this.profile)}&order=oldest&limit=1&offset=0&inline_images=false&include_compacted=true`)
        if (!this.current(generation)) return
        const first = Array.isArray(page.messages) ? historyMessages(page)[0] : undefined
        const saved = this.recoveryDraft
        const expected = saved?.images.some(isPdfAttachment) ? saved.prompt : saved?.draft.trim()
        if (!saved || expected === undefined || page.profile !== this.profile || page.session_id !== client.state.selected || first?.role !== 'user' || first.text !== expected || (first.images?.length || 0) !== saved.images.filter(image => !isPdfAttachment(image)).length) throw new Error('Hermes has not confirmed this ask in stored history. The draft is retained; check the classic chat. No reference was written.')
      }
      // Recovery never creates a chat or resubmits a prompt.
      await this.map(client, generation, this.recoveryDraft && (this.recoveryDraft.draft.trim() || this.recoveryDraft.images.filter(isPdfAttachment).map(file => file.name).join(', ')))
      if (!this.current(generation)) return
      this.state.threads.set(client.state.selected, client)
      if (this.state.recoveryKind === 'unknown') { client.state.draft = ''; client.state.images = []; client.acknowledgeUncertain() }
      this.state.recovery = undefined; this.state.recoveryKind = ''; this.recoveryDraft = undefined; this.state.error = ''
      const next = await this.create(true)
      if (!this.current(generation)) { next.dispose(); return }
      await this.installRoot(next)
    } catch (error) { if (this.current(generation)) this.state.error = error instanceof Error ? error.message : 'Agent membership is unavailable.' }
    finally { if (this.current(generation)) this.state.busy = false }
  }
  async resumeDraft() {
    const client = this.state.recovery, saved = this.recoveryDraft
    if (!client || !saved || this.state.recoveryKind !== 'unsent' || this.state.busy) return
    const generation = this.generation
    this.state.busy = true
    try {
      const next = await this.create()
      if (!this.current(generation)) { next.dispose(); return }
      next.state.draft = saved.draft; next.state.images = [...saved.images]
      await this.installRoot(next)
      if (!this.current(generation)) return
      this.state.recovery = undefined; this.state.recoveryKind = ''; this.recoveryDraft = undefined; this.state.error = ''
      client.dispose()
    } catch (error) { if (this.current(generation)) this.state.error = error instanceof Error ? error.message : 'The draft could not be reopened.' }
    finally { if (this.current(generation)) this.state.busy = false }
  }
  async open(id: string) {
    const generation = this.generation, opening = ++this.opening
    try {
      if (!this.state.entries.some(entry => entry.id === id)) {
        const result = await this.api.request<Metadata>(`${this.path()}&id=${encodeURIComponent(id)}`)
        if (!this.current(generation) || opening !== this.opening) return
        const entries = this.metadataEntries(result)
        if (entries.length !== 1 || result.hasMore !== false) throw new Error('This chat is not available in this Agent channel.')
        const entry = entries[0]!
        if (entry.id !== id) throw new Error('Agent reference lookup returned a different chat.')
        this.state.entries.push(this.mergeEntry(entry)); this.state.entries.sort((a, b) => a.order - b.order)
        if (result.summaryCache === true) this.state.summaryCache = true
        this.followSummaries(result.summaryPending === true)
      }
      this.state.selected = id
      const existing = this.state.threads.get(id)
      if (existing) {
        const entry = this.state.entries.find(entry => entry.id === id)!
        if (existing.state.connection === 'ready') entry.replyCount = agentReplyCount(entry, existing.state)
        await existing.open(id, this.profile)
        return
      }
      const client = await this.create()
      if (!this.current(generation) || opening !== this.opening) { client.dispose(); return }
      this.state.threads.set(id, client)
      await client.open(id, this.profile)
      if (!this.current(generation)) return
      const saved = this.drafts.get(id)
      if (saved) { client.state.draft = saved.draft; client.state.images = saved.images; this.drafts.delete(id) }
    } catch (error) {
      if (this.current(generation) && opening === this.opening) { this.state.selected = ''; this.state.error = error instanceof Error ? error.message : 'The thread is unavailable.' }
    }
  }
  releaseForClassic(id: string) {
    const client = this.state.threads.get(id) || (this.state.recovery?.state.selected === id ? this.state.recovery : undefined) || (this.state.root?.state.selected === id ? this.state.root : undefined)
    if (!client) return
    if (client.state.uncertain || client.state.sending) {
      client.quarantineUncertain()
      return { id, profile: client.state.profile }
    }
    if (client === this.state.root || client === this.state.recovery) return
    this.drafts.set(id, { draft: client.state.draft, images: client.state.images })
    client.dispose(); this.state.threads.delete(id)
  }
  trim() {
    for (const [id, client] of this.state.threads) {
      const state = client.state
      if (id === this.state.selected || state.uncertain || state.running || state.sending || state.actionPending || state.settingsPending || state.requests.length || state.approvals.length || state.connection !== 'ready') continue
      const entry = this.state.entries.find(entry => entry.id === id)
      if (entry) entry.replyCount = agentReplyCount(entry, state)
      this.releaseForClassic(id)
    }
  }
  private isReading(id: string) {
    const client = this.state.threads.get(id)
    if (!client || this.reading !== id || this.state.selected !== id || client.state.selected !== id || client.state.connection !== 'ready') return false
    try { this.assertClient(client); return true } catch { return false }
  }
  setReading(id: string): void {
    this.reading = id
    if (!id || !this.isReading(id)) { this.reading = ''; return }
    const entry = this.state.entries.find(entry => entry.id === id)
    if (entry) {
      entry.unread = false; entry.unreadKey = undefined
      const observed = this.state.threads.get(id)!.state.messages.flatMap(message => message.rowId === undefined ? [] : [message.rowId])
      this.replyBaselines.set(id, Math.max(this.replyBaselines.get(id) || 0, ...observed))
      this.acknowledgements.set(id, (this.acknowledgements.get(id) || 0) + 1)
      if (this.state.summaryCache) {
        this.pendingReplies.delete(id)
        const watermark = Math.max(this.readWatermarks.get(id) || 0, entry.readThrough || 0, entry.latestReplyId || 0, ...observed.filter(id => Number.isSafeInteger(id) && id >= 0))
        entry.readThrough = watermark
        this.readWatermarks.set(id, watermark)
        void this.persistRead(id)
      }
    }
  }
  readConversation(client: AgentClient): void {
    if (!this.key || !this.state.enabled || client.state.connection !== 'ready') return
    try { this.assertClient(client) } catch { return }
    const id = client.state.selected, entry = this.state.entries.find(row => row.id === id)
    if (!entry) return
    const observed = Math.max(0, ...client.state.messages.flatMap(message => message.rowId === undefined ? [] : [message.rowId]))
    const latest = entry.latestReplyId || Number(entry.unreadKey?.replace(/^row-/, '')) || this.replyBaselines.get(id) || 0
    // A project may still show an older history window than the Agent summary.
    if (!observed || observed < latest || !entry.unread && observed <= (this.replyBaselines.get(id) || 0)) return
    entry.unread = false; entry.unreadKey = undefined
    this.replyBaselines.set(id, observed)
    this.acknowledgements.set(id, (this.acknowledgements.get(id) || 0) + 1)
    if (this.state.summaryCache && observed > (this.readWatermarks.get(id) || 0)) {
      this.pendingReplies.delete(id)
      entry.readThrough = Math.max(entry.readThrough || 0, observed)
      this.readWatermarks.set(id, entry.readThrough)
      void this.persistRead(id)
    }
  }
  close() { this.reading = ''; this.state.selected = ''; this.opening++ }
  private readingObservation(id: string): ReadingObservation {
    return { reading: this.isReading(id), acknowledgement: this.acknowledgements.get(id) }
  }
  preview(id: string, refresh = false): Promise<void> {
    if (this.state.summaryCache) return refresh ? this.queueCacheRefresh(id) : Promise.resolve()
    return this.queuePreview(id, refresh, this.readingObservation(id))
  }
  private queuePreview(id: string, refresh: boolean, observation: ReadingObservation): Promise<void> {
    const queued = this.previews.find(row => row.id === id)
    if (queued) { queued.refresh ||= refresh; return Promise.resolve() }
    if (this.previewing.has(id)) return Promise.resolve()
    return new Promise(resolve => { this.previews.push({ id, generation: this.generation, refresh, observation, resolve }); this.pumpPreviews() })
  }
  private pumpPreviews() {
    while (this.previewing.size < 2 && this.previews.length) {
      const row = this.previews.shift()!
      if (!this.current(row.generation)) { row.resolve(); continue }
      void this.readPreview(row.id, row.refresh, row.observation).finally(() => { row.resolve(); this.pumpPreviews() })
    }
  }
  private async readPreview(id: string, refresh: boolean, { reading, acknowledgement }: ReadingObservation) {
    const entry = this.state.entries.find(row => row.id === id)
    if (!entry || this.previewing.has(id) || this.previewing.size >= 2 || (!refresh && entry.ask !== undefined)) return
    const generation = this.generation
    this.previewing.add(id)
    try {
      const base = `/api/sessions/${encodeURIComponent(id)}/messages?profile=${encodeURIComponent(this.profile)}&inline_images=false&include_compacted=true`
      const oldest = entry.ask === undefined ? await this.api.request<HistoryPage>(`${base}&order=oldest&limit=1&offset=0`) : undefined
      if (!this.current(generation)) return
      const latest = await this.api.request<HistoryPage>(`${base}&order=latest&limit=8&offset=0`)
      if (!this.current(generation)) return
      const valid = (page: HistoryPage, limit: number) => page.session_id === id && page.profile === this.profile && Array.isArray(page.messages) && page.pagination?.offset === 0 && page.pagination.limit === limit && Number.isSafeInteger(page.pagination.returned) && page.pagination.returned >= 0 && page.pagination.returned <= limit && page.pagination.returned === page.messages.length
      if ((oldest && !valid(oldest, 1)) || !valid(latest, 8)) throw new Error('Chat replies are unavailable.')
      if (this.invalidatedPreviews.has(id)) return
      if (oldest) {
        const root = historyMessages(oldest)[0]
        if (root?.role === 'user' && !root.kind) { entry.ask = root.text || 'Image'; entry.rootKey = root.key }
      }
      const messages = historyMessages(latest)
      const baseline = this.replyBaselines.get(id)
      const replies = conversationTurns(messages, false).flatMap(turn => turn.role === 'assistant' ? turn.blocks.flatMap(block =>
        block.kind === 'text' && block.message.role === 'assistant' && !block.message.tool &&
        !['async_delegation_complete', 'process_complete', 'slash_command', 'hidden'].includes(block.message.kind || '') &&
        block.message.text.trim() && block.message.rowId !== undefined ? [block.message] : [],
      ) : [])
      const fresh = replies.filter(message => baseline !== undefined && message.rowId! > baseline)
      if (fresh.length && !reading && !this.isReading(id) && acknowledgement === this.acknowledgements.get(id)) entry.unread = true
      if (entry.unread && !entry.unreadKey) entry.unreadKey = (baseline === undefined ? replies.at(-1) : fresh[0])?.key
      // Durable row IDs also order their row-* keys; stale windows must never lower the watermark.
      const durableIds = latest.messages.flatMap(row => (row.id ?? row.row_id) === undefined ? [] : [row.id ?? row.row_id!])
      this.replyBaselines.set(id, Math.max(baseline || 0, ...durableIds))
      entry.replyCount = latest.pagination.offset === 0 && latest.pagination.returned === latest.messages.length && latest.pagination.returned < latest.pagination.limit && messages[0]?.role === 'user' ? visibleReplies(messages) : undefined
      entry.error = ''
    } catch { if (this.current(generation)) entry.error = 'Chat replies unavailable. Open the thread or retry.' }
    finally {
      if (this.current(generation)) {
        this.previewing.delete(id)
        const observation = this.invalidatedPreviews.get(id)
        this.invalidatedPreviews.delete(id)
        if (observation) void this.queuePreview(id, true, observation)
      }
    }
  }
  dispose() {
    clearTimeout(this.searchTimer); this.searchRevision++
    this.generation++; this.read++; this.opening++; this.modelRevision++; this.modelRestore++
    this.preparedPersistence = false; this.preparing.clear(); this.localPrepared.clear()
    this.modelSaveFailed = false; this.modelLocalChoice = false; this.requestedModel = undefined; this.restoringModel = undefined; this.modelPersistence = false
    this.enabling = undefined; this.failedRoot = undefined; this.recoveryDraft = undefined
    const clients = new Set([...this.state.threads.values(), this.state.root, this.state.recovery])
    clients.forEach(client => client?.dispose())
    Object.assign(this.state, agentChannelState())
    this.previews.splice(0).forEach(row => row.resolve())
    clearTimeout(this.summaryTimer); this.summaryTimer = undefined; this.summaryPolls = 0
    this.cacheRefreshes.forEach(waiting => waiting.forEach(resolve => resolve())); this.cacheRefreshes.clear(); this.refreshingCache = false
    this.pendingReplies.clear(); this.readWatermarks.clear(); this.persistedReads.clear(); this.writingReads.clear()
    this.reading = ''; this.acknowledgements.clear(); this.replyBaselines.clear(); this.drafts.clear(); this.previewing.clear(); this.invalidatedPreviews.clear(); this.checkingMembership.clear(); this.key = ''
  }
}
