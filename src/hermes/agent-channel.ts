import { markRaw, reactive } from 'vue'
import { ChatClient, initialState } from './chat'
import { HermesApi } from './api'
import { Gateway } from './gateway'
import { slashCommand } from './commands'
import { conversationTurns, historyMessages } from './transcript'
import type { HistoryPage, Message, SessionRow } from './types'

type ReadingObservation = { reading: boolean; acknowledgement?: number }
export type AgentClient = Pick<ChatClient, keyof ChatClient>
export interface AgentEntry { id: string; order: number; created: number; ask?: string; rootKey?: string; replyCount?: number; unread?: boolean; unreadKey?: string; error?: string }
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
  if (state.hasOlder || !first || (state.historyOffset === 0 && first.key !== entry.rootKey)) return undefined
  return visibleReplies(state.messages)
}
export function agentChannelState() {
  return { entries: [] as AgentEntry[], memberIds: new Set<string>(), membershipError: '', root: undefined as AgentClient | undefined, selected: '', threads: new Map<string, AgentClient>(), enabled: false, loaded: false, loading: false, busy: false, hasMore: false, error: '', recoveryKind: '' as '' | 'mapping' | 'unknown' | 'unsent', recovery: undefined as AgentClient | undefined }
}
export type AgentChannelState = ReturnType<typeof agentChannelState>
function reference(value: unknown): AgentEntry {
  const row = value as AgentEntry | null
  if (!row || typeof row.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(row.id) || !Number.isSafeInteger(row.order) || row.order <= 0 || !Number.isSafeInteger(row.created) || row.created < 0) throw new Error('Agent metadata response is invalid. Refresh before continuing.')
  return { id: row.id, order: row.order, created: row.created }
}
export class AgentChannel {
  private key = ''
  private profile = ''
  private principal = ''
  private endpoint = ''
  private generation = 0
  private read = 0
  private opening = 0
  private enabling?: Promise<void>
  private recoveryDraft?: { draft: string; images: ReturnType<typeof initialState>['images'] }
  private reading = ''
  private acknowledgements = new Map<string, number>()
  private replyBaselines = new Map<string, number>()
  private previewing = new Set<string>()
  private invalidatedPreviews = new Map<string, ReadingObservation>()
  private checkingMembership = new Set<string>()
  private previews: Array<{ id: string; generation: number; refresh: boolean; observation: ReadingObservation; resolve: () => void }> = []
  private drafts = new Map<string, { draft: string; images: ReturnType<typeof initialState>['images'] }>()
  onChange: () => void = () => {}
  onReply: (session: SessionRow) => void = () => {}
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
  private async create() {
    const client = this.make()
    const generation = this.generation
    client.onReply = session => {
      if (!this.current(generation) || (session.profile || this.profile) !== this.profile) return
      try { this.assertClient(client) } catch { return }
      if (this.state.threads.get(session.id) !== client && !([this.state.root, this.state.recovery].includes(client) && client.state.selected === session.id)) return
      const entry = this.state.entries.find(entry => entry.id === session.id)
      if (entry) {
        if (!this.isReading(entry.id)) entry.unread = true
        if (this.previewing.has(entry.id)) this.invalidatedPreviews.set(entry.id, this.readingObservation(entry.id))
        else void this.preview(entry.id, true)
      }
      this.onReply(session); this.onChange()
    }
    await client.start(this.profile)
    if (!this.current(generation)) { client.dispose(); return client }
    try {
      this.assertClient(client)
      if (client.state.connection !== 'ready') throw new Error(client.state.error || 'Connect to Hermes before opening Agent view.')
    } catch (error) { client.dispose(); throw error }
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
    if (!this.current(generation) || !this.state.loaded || this.state.root) return
    try {
      const root = await this.create()
      if (!this.current(generation)) { root.dispose(); return }
      this.state.root = root
    } catch (error) { if (this.current(generation)) this.state.error = error instanceof Error ? error.message : 'Agent connection unavailable.' }
  }
  hide() { this.state.enabled = false; this.close() }
  isMember(session: Pick<SessionRow, 'id' | 'profile'>) {
    return this.state.enabled && (session.profile || this.profile) === this.profile &&
      (this.state.memberIds.has(session.id) || this.state.entries.some(entry => entry.id === session.id))
  }
  async syncMembership(sessions: SessionRow[]) {
    if (!this.key || !this.state.enabled) return
    const generation = this.generation
    const ids = [...new Set(sessions.filter(session => (session.profile || this.profile) === this.profile && !this.isMember(session) && !this.checkingMembership.has(session.id)).map(session => session.id))]
    ids.forEach(id => this.checkingMembership.add(id))
    try {
      for (let offset = 0; offset < ids.length; offset += 40) {
        if (!this.current(generation) || !this.state.enabled) return
        const batch = ids.slice(offset, offset + 40)
        const query = batch.map(id => `&id=${encodeURIComponent(id)}`).join('')
        const result = await this.api.request<{ scope: string; principal: string; profile: string; entries: unknown[]; hasMore: boolean }>(this.path() + query)
        if (!this.current(generation) || !this.state.enabled) return
        if (result.scope !== this.key || result.principal !== this.principal || result.profile !== this.profile || !Array.isArray(result.entries) || result.entries.length > batch.length || result.hasMore !== false) throw new Error('Invalid Agent membership lookup.')
        const entries = result.entries.map(reference)
        if (new Set(entries.map(entry => entry.id)).size !== entries.length || entries.some(entry => !batch.includes(entry.id))) throw new Error('Invalid Agent membership lookup.')
        entries.forEach(entry => this.state.memberIds.add(entry.id))
        this.state.membershipError = ''
      }
    } catch {
      if (this.current(generation)) this.state.membershipError = 'Could not separate Agent chats. Other chats remain accessible.'
    } finally {
      if (this.current(generation)) ids.forEach(id => this.checkingMembership.delete(id))
    }
  }
  async refresh(more = false) {
    if (!this.key || this.state.loading) return
    const generation = this.generation, read = ++this.read
    this.state.loading = true
    try {
      const before = more ? this.state.entries[0]?.order || 0 : 0
      const result = await this.api.request<{ scope: string; principal: string; profile: string; entries: unknown[]; hasMore: boolean }>(`${this.path()}&before=${before}`)
      if (!this.current(generation) || read !== this.read) return
      if (result.scope !== this.key || result.principal !== this.principal || result.profile !== this.profile || !Array.isArray(result.entries) || result.entries.length > 40 || typeof result.hasMore !== 'boolean') throw new Error('Agent metadata response is invalid.')
      const entries = result.entries.map(reference)
      if (entries.some((entry, index) => (index > 0 && entry.order <= entries[index - 1]!.order) || (before > 0 && entry.order >= before)) || new Set(entries.map(entry => entry.id)).size !== entries.length) throw new Error('Agent metadata order is invalid.')
      const old = new Map(this.state.entries.map(entry => [entry.id, entry]))
      const merged = entries.map(entry => old.has(entry.id) ? Object.assign(old.get(entry.id)!, entry) : entry)
      // A refresh of page one must not drop already loaded pages or locally acknowledged roots.
      this.state.entries = [...new Map([...this.state.entries, ...merged].map(entry => [entry.id, entry])).values()].sort((a, b) => a.order - b.order)
      this.state.hasMore = more || this.state.entries.length <= 40 ? result.hasMore : this.state.hasMore
      this.state.loaded = true; this.state.error = this.state.recovery ? this.state.error : ''
    } catch (error) { if (this.current(generation)) this.state.error = error instanceof Error ? error.message : 'Agent metadata is unavailable.' }
    finally { if (this.current(generation) && read === this.read) this.state.loading = false }
  }
  async launch() {
    const root = this.state.root
    if (!root || this.state.busy || this.state.recovery || !this.state.loaded || (!root.state.draft.trim() && !root.state.images.length) || root.state.settingsPending || root.state.modelConfirmation || root.state.connection !== 'ready') return
    if (slashCommand(root.state.draft.trim())) { this.state.error = 'Run slash commands in a chat or thread. Your root draft is retained.'; return }
    const generation = this.generation, draft = root.state.draft, images = root.state.images
    this.state.busy = true; this.state.error = ''
    let started = false
    try {
      this.assertClient(root)
      const verified = await this.api.request<{ scope: string; principal: string; profile: string }>(this.path())
      if (!this.current(generation)) return
      if (verified.scope !== this.key || verified.principal !== this.principal || verified.profile !== this.profile) throw new Error('Authenticated Hermes scope changed. Reopen Agent view before sending.')
      started = true
      if (!root.state.runtime) {
        await root.newChat()
        if (!this.current(generation)) return
        root.state.draft = draft; root.state.images = images
      }
      if (!root.state.selected || !root.state.runtime || root.state.connection !== 'ready' || root.state.error) throw new Error(root.state.error || 'Chat creation outcome is unknown. Check classic history before creating another ask.')
      this.assertClient(root)
      await root.send()
      if (!this.current(generation)) return
      if (root.state.submission !== 'accepted') throw new Error(root.state.submission === 'unknown' ? 'Prompt outcome is unknown. Open the chat and check before sending again.' : root.state.error || 'Hermes did not accept the ask. Open the chat to recover.')
      this.replyBaselines.set(root.state.selected, 0)
      this.state.threads.set(root.state.selected, root)
      await this.map(root, generation, draft)
      if (!this.current(generation)) return
      this.state.root = undefined
      const next = await this.create()
      if (!this.current(generation)) { next.dispose(); return }
      this.state.root = next
      this.onChange()
    } catch (error) {
      if (!this.current(generation)) return
      if (started) {
        this.state.recovery = root
        this.state.recoveryKind = root.state.submission === 'accepted' ? 'mapping' : root.state.submission === 'unknown' ? 'unknown' : 'unsent'
        this.recoveryDraft = { draft, images: [...images] }
        if (this.state.recoveryKind === 'unsent') { root.state.draft = draft; root.state.images = [...images] }
      }
      this.state.error = error instanceof Error ? error.message : 'The ask needs recovery. It was not retried.'
      this.onChange()
    } finally { if (this.current(generation)) this.state.busy = false }
  }
  private async map(client: AgentClient, generation: number, rootAsk?: string) {
    const result = await this.api.request<{ scope: string; principal: string; profile: string; entry: unknown }>(this.path(), { method: 'POST', body: JSON.stringify({ id: client.state.selected, scope: this.key }) })
    if (!this.current(generation)) return
    const entry = reference(result.entry)
    if (result.scope !== this.key || result.principal !== this.principal || result.profile !== this.profile || entry.id !== client.state.selected) throw new Error('Agent membership was not confirmed. The real chat remains in classic history.')
    if (this.state.entries.some(row => row.id !== entry.id && row.order === entry.order)) throw new Error('Agent membership order was not confirmed.')
    if (!this.state.entries.some(row => row.id === entry.id)) {
      if (rootAsk !== undefined) {
        entry.ask = rootAsk.trim() || 'Image'
        entry.rootKey = client.state.messages.find(message => message.role === 'user' && !message.kind)?.key
      }
      this.state.entries.push(entry)
    }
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
        if (!this.recoveryDraft || page.profile !== this.profile || page.session_id !== client.state.selected || first?.role !== 'user' || first.text !== this.recoveryDraft.draft.trim() || (first.images?.length || 0) !== this.recoveryDraft.images.length) throw new Error('Hermes has not confirmed this ask in stored history. The draft is retained; check the classic chat. No reference was written.')
      }
      // Recovery never creates a chat or resubmits a prompt.
      await this.map(client, generation, this.recoveryDraft?.draft)
      if (!this.current(generation)) return
      this.state.threads.set(client.state.selected, client)
      if (this.state.recoveryKind === 'unknown') { client.state.draft = ''; client.state.images = []; client.acknowledgeUncertain() }
      this.state.recovery = undefined; this.state.recoveryKind = ''; this.recoveryDraft = undefined; this.state.error = ''; this.state.root = undefined
      const next = await this.create()
      if (!this.current(generation)) { next.dispose(); return }
      this.state.root = next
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
      this.state.root = next; this.state.recovery = undefined; this.state.recoveryKind = ''; this.recoveryDraft = undefined; this.state.error = ''
      client.dispose()
    } catch (error) { if (this.current(generation)) this.state.error = error instanceof Error ? error.message : 'The draft could not be reopened.' }
    finally { if (this.current(generation)) this.state.busy = false }
  }
  async open(id: string) {
    const generation = this.generation, opening = ++this.opening
    try {
      if (!this.state.entries.some(entry => entry.id === id)) {
        const result = await this.api.request<{ scope: string; principal: string; profile: string; entries: unknown[]; hasMore: boolean }>(`${this.path()}&id=${encodeURIComponent(id)}`)
        if (!this.current(generation) || opening !== this.opening) return
        if (result.scope !== this.key || result.principal !== this.principal || result.profile !== this.profile || !Array.isArray(result.entries) || result.entries.length !== 1 || result.hasMore !== false) throw new Error('This chat is not available in this Agent channel.')
        const entry = reference(result.entries[0])
        if (entry.id !== id) throw new Error('Agent reference lookup returned a different chat.')
        this.state.entries.push(entry); this.state.entries.sort((a, b) => a.order - b.order)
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
    }
  }
  close() { this.reading = ''; this.state.selected = ''; this.opening++ }
  private readingObservation(id: string): ReadingObservation {
    return { reading: this.isReading(id), acknowledgement: this.acknowledgements.get(id) }
  }
  preview(id: string, refresh = false): Promise<void> {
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
    this.generation++; this.read++; this.opening++
    this.enabling = undefined; this.recoveryDraft = undefined
    const clients = new Set([...this.state.threads.values(), this.state.root, this.state.recovery])
    clients.forEach(client => client?.dispose())
    Object.assign(this.state, agentChannelState())
    this.previews.splice(0).forEach(row => row.resolve())
    this.reading = ''; this.acknowledgements.clear(); this.replyBaselines.clear(); this.drafts.clear(); this.previewing.clear(); this.invalidatedPreviews.clear(); this.checkingMembership.clear(); this.key = ''
  }
}
