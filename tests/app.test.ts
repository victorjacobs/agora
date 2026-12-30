import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive, ref } from 'vue'
import App from '../src/App.vue'
import ChatSurface from '../src/ChatSurface.vue'
import { ChatClient, initialState } from '../src/hermes/chat'
import { AgentChannel } from '../src/hermes/agent-channel'
import { HermesApi } from '../src/hermes/api'
import { Gateway } from '../src/hermes/gateway'
import { CronApi } from '../src/hermes/cron'
import { historyMessages } from '../src/hermes/transcript'

let cleanup = () => {}
beforeEach(() => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })))
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
})
afterEach(() => { cleanup(); document.body.innerHTML = ''; localStorage.clear(); vi.unstubAllGlobals() })

function renderApp() {
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(App)
  app.mount(host)
  cleanup = () => app.unmount()
  return host
}

function chooseWorkspace(host: HTMLElement, value: string) {
  const control = host.querySelector<HTMLSelectElement>('[aria-label="Workspace"]')!
  control.value = value; control.dispatchEvent(new Event('change'))
}

function mountApp(connection: 'ready' | 'connecting' = 'ready', endpoint = '') {
  let client!: ChatClient
  vi.spyOn(ChatClient.prototype, 'start').mockImplementation(async function (this: ChatClient) {
    client = this
    Object.assign(this.state, {
      connection, endpoint, selected: 'stored', runtime: 'runtime',
      title: 'Synthetic conversation', profile: 'work',
    })
  })
  const host = renderApp()
  return { host, client }
}

describe('chat interface', () => {
  it('opens usage from the header without an Account screen, quota prefetch or chat changes', async () => {
    window.history.replaceState(null, '', '/?view=chat')
    const { host, client } = mountApp()
    Object.assign(client.state, { identity: 'Fictional operator', draft: 'Keep editing', modelProviders: [{ slug: 'test', name: 'Test', models: [] }], provider: 'test' })
    const quota = vi.spyOn(client, 'providerQuota').mockResolvedValue({ windows: [{ label: 'Weekly', remaining: 70 }], details: [] })
    await nextTick()
    expect(host.querySelector('option[value="account"], .account-view, [aria-label="Account"]')).toBeNull()
    expect(quota).not.toHaveBeenCalled()
    host.querySelector<HTMLButtonElement>('[aria-label="Usage"]')!.click()
    await vi.waitFor(() => expect(document.querySelector('[aria-label="Usage details"]')?.textContent).toContain('70% left'))
    expect(quota).toHaveBeenCalledExactlyOnceWith('test', 'work')
    expect(host.querySelector<HTMLTextAreaElement>('#prompt')!.value).toBe('Keep editing')
    expect([client.state.selected, client.state.runtime, client.state.profile]).toEqual(['stored', 'runtime', 'work'])
    document.querySelector<HTMLElement>('[aria-label="Usage details"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await nextTick()
    expect(document.querySelector('[aria-label="Usage details"]')).toBeNull()
    expect(document.activeElement).toBe(host.querySelector('[aria-label="Usage"]'))
  })

  it('discards pending quota and closes the popover when its profile changes', async () => {
    window.history.replaceState(null, '', '/?view=chat')
    const { host, client } = mountApp()
    Object.assign(client.state, { modelProviders: [{ slug: 'test', name: 'Test', models: [] }], provider: 'test' })
    let release!: (value: { windows: []; details: []; plan: string }) => void
    const pending = new Promise<{ windows: []; details: []; plan: string }>(resolve => release = resolve)
    const quota = vi.spyOn(client, 'providerQuota').mockReturnValueOnce(pending).mockResolvedValue({ windows: [], details: [], plan: 'New profile' })
    await nextTick()
    host.querySelector<HTMLButtonElement>('[aria-label="Usage"]')!.click()
    await vi.waitFor(() => expect(quota).toHaveBeenCalledExactlyOnceWith('test', 'work'))
    client.state.profile = 'personal'
    await nextTick()
    expect(document.querySelector('.usage-popover')).toBeNull()
    release({ windows: [], details: [], plan: 'Old profile' })
    await nextTick()
    host.querySelector<HTMLButtonElement>('[aria-label="Usage"]')!.click()
    await vi.waitFor(() => expect(document.querySelector('.usage-popover')?.textContent).toContain('New profile'))
    expect(document.querySelector('.usage-popover')?.textContent).not.toContain('Old profile')
    expect(quota).toHaveBeenLastCalledWith('test', 'personal')
  })

  it.each(['/?view=account', '/?view=account&session=stored'])('normalizes the retired Account URL %s without creating a chat', async url => {
    window.history.replaceState(null, '', url)
    const create = vi.spyOn(ChatClient.prototype, 'newChat')
    const { host } = mountApp()
    await nextTick()
    expect(new URL(window.location.href).searchParams.get('view')).not.toBe('account')
    expect(host.querySelector('.account-view')).toBeNull()
    expect(create).not.toHaveBeenCalled()
  })

  it('keeps failed deliberate usage-popover sign out visible without invalidating the active chat', async () => {
    window.history.replaceState(null, '', '/?view=chat')
    const { host, client } = mountApp()
    client.state.identity = 'Fictional operator'
    client.state.draft = 'Retain the draft'
    const forget = vi.spyOn(client, 'forgetLastChat')
    const dispose = vi.spyOn(client, 'dispose')
    const request = vi.fn().mockResolvedValue(new Response('{}', { status: 503 }))
    vi.stubGlobal('fetch', request)
    await nextTick()
    host.querySelector<HTMLButtonElement>('[aria-label="Usage"]')!.click(); await nextTick()
    expect(host.querySelector('[aria-label="Settings"]')).toBeNull()
    expect(document.querySelectorAll('.usage-signout')).toHaveLength(1)
    expect(request).not.toHaveBeenCalled()
    document.querySelector<HTMLButtonElement>('.usage-signout')!.click()
    document.querySelector<HTMLButtonElement>('.usage-signout')!.click()
    await vi.waitFor(() => expect(document.querySelector('.usage-popover [role="alert"]')?.textContent).toContain('Could not sign out'))
    expect(request).toHaveBeenCalledExactlyOnceWith('/auth/logout', { method: 'POST', credentials: 'same-origin', redirect: 'manual' })
    expect(forget).not.toHaveBeenCalled()
    expect(dispose).not.toHaveBeenCalled()
    expect([client.state.connection, client.state.selected, client.state.runtime, client.state.draft]).toEqual(['ready', 'stored', 'runtime', 'Retain the draft'])
  })
  it('uses one desktop workspace heading and one conversation action menu', async () => {
    window.history.replaceState(null, '', '/?view=chat')
    const { host } = mountApp()
    await nextTick()
    expect(host.querySelectorAll('.sidebar [aria-label="Workspace"]')).toHaveLength(1)
    expect(host.querySelector('.conversation-header [aria-label="Workspace"]')).toBeNull()
    expect(host.querySelector('.drawer-chat-actions, .drawer-footer, .drawer-destinations, .project-destinations')).toBeNull()
    expect(host.querySelector('.conversation-header [aria-label="Open navigation"]')).toBeNull()
    expect(host.querySelector('option[value="chat"]')?.textContent).toBe('Projects')
    expect(host.querySelector('option[value="new-project"], .project-index')).toBeNull()
    const actions = host.querySelector<HTMLButtonElement>('[aria-label="Project actions"]')!
    expect(actions).not.toBeNull()
    actions.click(); await nextTick()
    expect([...document.querySelectorAll('[role="menuitem"]')].map(button => button.textContent)).toEqual(['Pin project', 'Rename project', 'Delete project'])
  })
  it('uses native standalone history as Projects without touching obsolete local groups', async () => {
    window.history.replaceState(null, '', '/?view=chat')
    vi.spyOn(AgentChannel.prototype, 'enable').mockResolvedValue()
    const key = `agora.workspaces:${JSON.stringify(['https://hermes.test', 'alice', 'work'])}`
    localStorage.setItem(key, JSON.stringify({ version: 1, projects: [{ id: 'project-one', name: 'Fictional project', chats: [] }], bookmarks: [] }))
    const { host, client } = mountApp('ready', 'https://hermes.test')
    client.state.principal = 'alice'; client.state.launchProfile = 'work'
    client.state.sessions = [{ id: 'existing', title: 'Existing standalone project', profile: 'work' }]
    vi.spyOn(client, 'newChat').mockResolvedValue()
    await nextTick(); await nextTick()
    expect(host.querySelector('.session-title')?.textContent).toBe('Existing standalone project')
    expect(host.textContent).not.toContain('Fictional project')
    expect(host.querySelector('option[value="project-one"]')).toBeNull()
    host.querySelector<HTMLButtonElement>('.heading-new')!.click()
    expect(client.newChat).toHaveBeenCalledOnce()
    await nextTick()
    expect(JSON.parse(localStorage.getItem(key)!).projects[0].chats).toEqual([])
  })
  it('returns to an already selected chat without resuming it or disturbing the draft', async () => {
    const { host, client } = mountApp()
    client.state.sessions = [{ id: 'stored', title: 'Current chat', profile: 'work' }]
    client.state.draft = 'Keep editing this draft'
    const open = vi.spyOn(client, 'open').mockResolvedValue()
    await nextTick()
    chooseWorkspace(host, 'account')
    await nextTick()
    const workspace = host.querySelector<HTMLSelectElement>('[aria-label="Workspace"]')!
    workspace.value = 'chat'; workspace.dispatchEvent(new Event('change'))
    await nextTick()
    host.querySelector<HTMLButtonElement>('.session-row > .session')!.click()
    await nextTick()
    expect(open).not.toHaveBeenCalled()
    expect(client.state.draft).toBe('Keep editing this draft')
    expect(host.querySelector<HTMLTextAreaElement>('#prompt')!.value).toBe('Keep editing this draft')
    vi.spyOn(AgentChannel.prototype, 'releaseForClassic').mockReturnValueOnce({ id: 'stored', profile: 'work' })
    host.querySelector<HTMLButtonElement>('.session-row > .session')!.click()
    expect(open).toHaveBeenCalledExactlyOnceWith('stored', 'work')
    expect(client.state.uncertain).toBe(true)
    open.mockClear()
    client.state.profile = 'other'
    host.querySelector<HTMLButtonElement>('.session-row > .session')!.click()
    expect(open).toHaveBeenCalledExactlyOnceWith('stored', 'work')
  })

  it('keeps background chat refresh quiet in sidebar and switcher but shows explicit pagination', async () => {
    const { host, client } = mountApp()
    Object.assign(client.state, { sessions: [{ id: 'stored', title: 'Fictional chat', profile: 'work' }], sessionsOffset: 20, total: 60 })
    let resolve!: (page: { sessions: typeof client.state.sessions; total: number; offset: number; limit: number }) => void
    const sessions = vi.spyOn(HermesApi.prototype, 'sessions').mockImplementation(() => new Promise(done => { resolve = done }))
    await nextTick()
    const button = host.querySelector<HTMLButtonElement>('.load-more')!
    const switcherButton = host.querySelector<HTMLButtonElement>('.switcher-more')!
    const refreshing = client.refreshSessions()
    await nextTick()
    expect(button.textContent).toBe('Load more projects')
    expect(switcherButton.textContent).toBe('Load more projects')
    expect(button.disabled).toBe(false)
    expect(switcherButton.disabled).toBe(false)
    expect(host.querySelector('.switcher-notice[role="status"]')).toBeNull()
    resolve({ sessions: client.state.sessions, total: 60, offset: 0, limit: 20 })
    await refreshing; await nextTick()
    expect(host.querySelector('.load-more')).toBe(button)
    expect(host.querySelector('.switcher-more')).toBe(switcherButton)
    const more = client.refreshSessions(true)
    await nextTick()
    expect(button.textContent).toBe('Loading…')
    expect(switcherButton.textContent).toBe('Loading…')
    expect(button.disabled).toBe(true)
    expect(switcherButton.disabled).toBe(true)
    expect(host.querySelector('.switcher-notice[role="status"]')).toBeNull()
    resolve({ sessions: [{ id: 'older', title: 'Fictional older chat', profile: 'work' }], total: 60, offset: 20, limit: 20 })
    await more; await nextTick()
    expect(sessions).toHaveBeenLastCalledWith(undefined, 20)
    expect(button.textContent).toBe('Load more projects')
    expect(switcherButton.textContent).toBe('Load more projects')
  })

  it.each(['/?view=memory', '/?view=memory&session=stored'])('normalizes the retired Memory URL %s without mounting a memory workspace', async url => {
    window.history.replaceState(null, '', url)
    const { host } = mountApp()
    await nextTick()
    expect(new URL(window.location.href).searchParams.get('view')).not.toBe('memory')
    expect(host.querySelector('[aria-label="Memory"], .memory-view, .memory-state-view')).toBeNull()
    window.history.replaceState(null, '', url)
    window.dispatchEvent(new PopStateEvent('popstate'))
    await nextTick()
    expect(new URL(window.location.href).searchParams.get('view')).not.toBe('memory')
    window.history.replaceState(null, '', '/?view=chat')
  })
  it('shows the owning thread model in the mobile header without a thread model picker', async () => {
    window.history.replaceState(null, '', '/?view=agent')
    vi.stubGlobal('matchMedia', vi.fn(query => ({ matches: query === '(max-width: 760px)' })))
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    const ownerState = reactive(initialState())
    Object.assign(ownerState, { selected: 'thread', model: 'thread-model', provider: 'thread-provider', profile: 'work', connection: 'ready', messages: [{ key: 'ask', role: 'user', text: 'Fictional ask' }] })
    const owner = new ChatClient(ownerState)
    vi.spyOn(AgentChannel.prototype, 'enable').mockImplementation(async function (this: AgentChannel) {
      this.state.enabled = true; this.state.selected = 'thread'; this.state.threads.set('thread', owner)
    })
    const { host, client } = mountApp('ready', 'https://hermes.test')
    client.state.principal = 'alice'; client.state.launchProfile = 'work'; client.state.model = 'classic-model'
    const unmount = cleanup
    cleanup = () => { unmount(); owner.dispose(); window.history.replaceState(null, '', '/') }
    await nextTick(); await nextTick()
    const header = host.querySelector('.conversation-heading')!
    expect(header.querySelector('h1')?.textContent).toBe('Thread')
    expect(header.querySelector('.thread-model')?.textContent).toBe('thread-model')
    expect(header.textContent).not.toContain('classic-model')
    expect(host.querySelector('.agent-thread select[aria-label="Model"]')).toBeNull()
    ownerState.model = 'changed-thread-model'; await nextTick()
    expect(header.querySelector('.thread-model')?.textContent).toBe('changed-thread-model')
    ownerState.selected = 'different'; await nextTick()
    expect(host.querySelector('.conversation-heading .thread-model')).toBeNull()
  })
  it('keeps thread replies inline and settings-free while retaining named messages and classic settings', async () => {
    const state = reactive(initialState())
    Object.assign(state, { connection: 'ready', authRequired: true, identity: 'Victor', selected: 'thread', profile: 'work', messages: [{ key: 'ask', role: 'user', text: 'A focused question' }, { key: 'reply', role: 'assistant', text: 'A focused answer' }] })
    const client = new ChatClient(state), inline = ref(true), mobile = ref(false)
    const host = document.createElement('div'); document.body.append(host)
    const app = createApp(() => h(ChatSurface, { state, chat: client, mobile: mobile.value, inlineReply: inline.value }))
    app.mount(host)
    cleanup = () => { app.unmount(); client.dispose(); host.remove() }
    await nextTick()
    expect([...host.querySelectorAll('.message-author')].map(element => element.textContent)).toEqual(['Victor', 'Hermes'])
    expect(host.querySelector('select[aria-label="Model"]')).toBeNull()
    expect(host.querySelector('select[aria-label="Reasoning effort"]')).toBeNull()
    const scroll = host.querySelector('.chat-scroll')!
    expect(scroll.contains(host.querySelector('.transcript'))).toBe(true)
    expect(scroll.contains(host.querySelector('.composer-footer'))).toBe(true)
    expect(host.querySelector('textarea')?.getAttribute('rows')).toBe('1')
    expect(host.querySelector('.inline-flow')).not.toBeNull()
    mobile.value = true
    await nextTick()
    expect(host.querySelector('.inline-flow')).toBeNull()
    expect(host.querySelector('.transcript')?.getAttribute('aria-label')).toBe('Chat messages')
    expect(host.querySelector('.transcript')?.getAttribute('tabindex')).toBe('0')
    expect(host.querySelector('select[aria-label="Model"]')).toBeNull()
    expect(host.querySelector('.inline-reply')).not.toBeNull()
    inline.value = false
    await nextTick()
    expect(host.querySelector('select[aria-label="Model"]')).not.toBeNull()
    expect(host.querySelector('select[aria-label="Reasoning effort"]')).not.toBeNull()
    expect(host.querySelector('textarea')?.getAttribute('rows')).toBe('1')
    state.authRequired = false
    await nextTick()
    expect(host.querySelector('.message-author')?.textContent).toBe('You')
  })
  it.each(['workspace', 'switcher', 'history'])('preserves the uncertain-send fence when returning to classic through %s', async route => {
    window.history.replaceState(null, '', '/')
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value() { this.open = true } },
      close: { configurable: true, value() { this.open = false; this.dispatchEvent(new Event('close')) } },
    })
    const ownerState = reactive(initialState())
    Object.assign(ownerState, { selected: 'stored', runtime: 'agent-runtime', profile: 'work', connection: 'ready' })
    const owner = new ChatClient(ownerState)
    vi.spyOn(AgentChannel.prototype, 'enable').mockImplementation(async function (this: AgentChannel) {
      this.state.enabled = true
      this.state.threads.set('stored', owner)
    })
    const { host, client } = mountApp('ready', 'https://hermes.test')
    client.state.principal = 'alice'
    client.state.launchProfile = 'work'
    const unmount = cleanup
    cleanup = () => {
      unmount(); owner.dispose(); window.history.replaceState(null, '', '/')
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal'); Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
    }
    await nextTick()
    expect(host.querySelector('.agent-workspace')).not.toBeNull()
    const workspace = host.querySelector<HTMLSelectElement>('.agent-channel [aria-label="Workspace"]')!
    await vi.waitFor(() => expect(workspace.value).toBe('agent'))
    ownerState.uncertain = true
    client.state.draft = 'Do not resend the ambiguous followup'
    expect(client.state.uncertain).toBe(false)
    if (route === 'workspace') {
      const workspace = host.querySelector<HTMLSelectElement>('[aria-label="Workspace"]')!
      workspace.value = 'chat'; workspace.dispatchEvent(new Event('change'))
    }
    else if (route === 'switcher') {
      client.state.sessions = [{ id: 'stored', profile: 'work', title: 'Unconfirmed Agent chat' }]
      vi.spyOn(client, 'open').mockResolvedValue()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))
      await nextTick()
      host.querySelector<HTMLButtonElement>('[aria-label="Close Agent thread search"]')!.click()
      await nextTick()
      expect(host.querySelector('.agent-workspace')).not.toBeNull()
      expect(client.state.uncertain).toBe(false)
      // Agent search no longer offers classic chats; the classic switcher belongs to Projects.
      chooseWorkspace(host, 'chat')
      await nextTick()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))
      await nextTick()
      host.querySelector<HTMLElement>('.conversation-switcher [role="option"]')!.click()
    }
    else {
      window.history.replaceState(null, '', '/?view=chat')
      window.dispatchEvent(new PopStateEvent('popstate'))
    }
    await nextTick()
    expect(client.state.uncertain).toBe(true)
    expect(client.canSend()).toBe(false)
    expect(host.textContent).toContain('The last send may have reached Hermes')
    expect(ownerState.uncertain).toBe(true)
  })
  it.each([['/', true], ['/?view=chat', false], ['/?session=stored', false], ['/?view=agent&thread=stored', true]] as const)('enables Agent without an experimental setting or legacy preference while respecting %s', async (path, defaultAgent) => {
    window.history.replaceState(null, '', path)
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    const enable = vi.spyOn(AgentChannel.prototype, 'enable').mockImplementation(async function (this: AgentChannel) {
      this.state.enabled = true
      this.state.loaded = true
    })
    const open = vi.spyOn(AgentChannel.prototype, 'open').mockResolvedValue()
    localStorage.setItem(`agora.agent-view:${JSON.stringify(['https://hermes.test', 'alice', 'work'])}`, 'false')
    const { host, client } = mountApp('ready', 'https://hermes.test')
    client.state.principal = 'alice'
    client.state.launchProfile = 'work'
    client.state.draft = 'Classic draft'
    const unmount = cleanup
    cleanup = () => { unmount(); window.history.replaceState(null, '', '/') }
    await nextTick(); await nextTick()
    expect(enable).toHaveBeenCalledOnce()
    expect(host.querySelector('.workspace-switcher option[value="agent"]')).not.toBeNull()
    expect(host.querySelector<HTMLElement>('.agent-workspace')?.style.display).toBe(defaultAgent ? '' : 'none')
    expect(vi.mocked(ChatClient.prototype.start).mock.calls[0]?.[1]).toEqual({ restoreLastChat: !defaultAgent })
    if (path.includes('thread=')) expect(open).toHaveBeenCalledWith('stored')
    chooseWorkspace(host, 'chat')
    await nextTick()
    expect(host.querySelector('[aria-label="Agent view"]')).toBeNull()
    expect(host.querySelector('.account-view, [aria-label="Agent view"]')).toBeNull()
    expect(client.state.draft).toBe('Classic draft')
    expect(host.querySelector('.inbox-filters')?.textContent).toContain('For later')
  })
  it.each([false, true])('shows an aggregate unread dot on the Agent sidebar destination (mobile=%s)', async mobile => {
    window.history.replaceState(null, '', '/?view=chat')
    vi.stubGlobal('matchMedia', vi.fn(query => ({ matches: mobile && query === '(max-width: 760px)' })))
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    let channel!: AgentChannel
    vi.spyOn(AgentChannel.prototype, 'enable').mockImplementation(async function (this: AgentChannel) {
      channel = this
      this.state.enabled = true
      this.state.loaded = true
    })
    const { host, client } = mountApp('ready', 'https://hermes.test')
    const unmount = cleanup
    cleanup = () => { unmount(); window.history.replaceState(null, '', '/') }
    client.state.principal = 'alice'; client.state.launchProfile = 'work'
    await nextTick(); await nextTick()
    const destination = host.querySelector<HTMLElement>(mobile ? '.agent-destination' : '.workspace-control')!
    const control = () => mobile ? destination : destination.querySelector('select')!
    expect(destination.querySelector('.unread-reply')).toBeNull()
    channel.state.entries = [
      { id: 'first', order: 1, created: 1, ask: 'First ask', unread: true },
      { id: 'second', order: 2, created: 2, ask: 'Second ask', unread: true },
    ]
    await nextTick()
    expect(destination.querySelectorAll('.unread-reply')).toHaveLength(1)
    const description = control().getAttribute('aria-describedby')
    expect(description).toBeTruthy()
    expect(document.getElementById(description!)?.textContent).toBe('Unread Agent replies')
    channel.state.entries[0]!.unread = false; await nextTick()
    expect(destination.querySelector('.unread-reply')).not.toBeNull()
    channel.state.entries[1]!.unread = false; await nextTick()
    expect(destination.querySelector('.unread-reply')).toBeNull()
    expect(control().hasAttribute('aria-describedby')).toBe(false)
    channel.state.entries[0]!.unread = true; await nextTick()
    channel.dispose(); await nextTick()
    expect(host.querySelector('.agent-destination .unread-reply')).toBeNull()
  })
  it('resolves a selected header pin even when the selected chat is not in the loaded list', async () => {
    vi.spyOn(HermesApi.prototype, 'sessions').mockResolvedValue({ sessions: [], total: 0 })
    vi.spyOn(HermesApi.prototype, 'session').mockResolvedValue({ id: 'stored', profile: 'work', pinned: 1 })
    const { host } = mountApp('ready', window.location.origin)
    await nextTick()
    host.querySelector<HTMLButtonElement>('[aria-label="Project actions"]')!.click()
    await vi.waitFor(() => expect(document.querySelector('[role="menu"]')?.textContent).toContain('Unpin project'))
  })
  it('hides subagent chats from the sidebar and switcher without dropping branches or pagination rows', async () => {
    localStorage.setItem('agora.pinned-conversations', JSON.stringify({ [window.location.origin]: [{ id: 'child', profile: 'work' }] }))
    vi.spyOn(HermesApi.prototype, 'session').mockResolvedValue({ id: 'child', profile: 'work', title: 'Internal delegate', source: 'subagent' })
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value() { this.open = true } },
      close: { configurable: true, value() { this.open = false; this.dispatchEvent(new Event('close')) } },
    })
    const { host, client } = mountApp()
    const unmount = cleanup
    cleanup = () => { unmount(); Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal'); Reflect.deleteProperty(HTMLDialogElement.prototype, 'close') }
    const rows = [
      { id: 'parent', profile: 'work', title: 'Human chat', source: 'desktop' },
      { id: 'child', profile: 'work', title: 'Internal delegate', source: 'subagent', parent_session_id: 'parent' },
      { id: 'branch', profile: 'work', title: 'Human branch', source: 'desktop', parent_session_id: 'parent' },
      { id: 'legacy', profile: 'work', title: 'Older human chat' },
    ]
    client.state.sessions = rows
    client.state.total = 23
    await nextTick()
    expect([...host.querySelectorAll('.session-title')].map(el => el.textContent)).toEqual(['Human chat', 'Human branch', 'Older human chat'])
    expect(client.state.sessions).toHaveLength(4)
    expect(client.state.total).toBe(23)
    host.querySelector<HTMLButtonElement>('[aria-label="Search projects"]')!.click()
    await nextTick()
    const switcher = host.querySelector('.conversation-switcher')!
    expect([...switcher.querySelectorAll('.switcher-title')].map(el => el.textContent)).toEqual(['Human chat', 'Human branch', 'Older human chat'])
    client.state.searchQuery = 'shared query'
    client.state.searchResults = rows
    await nextTick()
    expect([...host.querySelectorAll('.session-title')].map(el => el.textContent)).toEqual(['Human chat', 'Human branch', 'Older human chat'])
    expect([...switcher.querySelectorAll('.switcher-title')].map(el => el.textContent)).toEqual(['Human chat', 'Human branch', 'Older human chat'])
  })

  it('finger-follows the shared mobile drawer and retains its edge on every workspace', async () => {
    vi.stubGlobal('matchMedia', vi.fn(query => ({ matches: query === '(max-width: 760px)', addEventListener() {}, removeEventListener() {} })))
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value() { this.open = true } },
      close: { configurable: true, value() { this.open = false; this.dispatchEvent(new Event('close')) } },
    })
    const { host, client } = mountApp()
    const unmount = cleanup
    cleanup = () => { unmount(); Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal'); Reflect.deleteProperty(HTMLDialogElement.prototype, 'close') }
    Object.assign(client.state, { draft: 'Retained draft', images: [{ id: 'image', name: 'fictional.png', dataUrl: 'data:image/png;base64,aA==', mime: 'image/png' }] })
    await nextTick()
    const dispatch = (target: EventTarget, type: string, x: number) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : [{ identifier: 0, clientX: x, clientY: 200 }] })
      target.dispatchEvent(event)
    }
    const edge = host.querySelector('.conversation-edge')!
    expect(edge).not.toBeNull()
    const sheet = host.querySelector<HTMLDialogElement>('.conversation-drawer')!
    dispatch(edge, 'touchstart', 2)
    dispatch(window, 'touchmove', 90)
    await nextTick()
    expect(sheet.open).toBe(true)
    expect(Number(sheet.style.getPropertyValue('--drawer-progress'))).toBeGreaterThan(0)
    expect(Number(sheet.style.getPropertyValue('--drawer-progress'))).toBeLessThan(1)
    expect(host.querySelector('main')?.hasAttribute('inert')).toBe(true)
    await vi.waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Close navigation'))
    window.dispatchEvent(new Event('touchcancel'))
    await nextTick()
    expect(sheet.open).toBe(false)
    expect(client.state.draft).toBe('Retained draft')
    expect(client.state.images).toHaveLength(1)
    expect([client.state.runtime, client.state.profile]).toEqual(['runtime', 'work'])
    // A real drag's compatibility click is intentionally swallowed.
    window.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    host.querySelector<HTMLButtonElement>('.mobile-menu')!.click()
    await nextTick()
    host.querySelector<HTMLButtonElement>('.drawer-destinations [aria-label="Results"]')!.click()
    await nextTick()
    expect(host.querySelector('.conversation-edge')).not.toBeNull()
    expect(sheet.classList.contains('conversation-drawer')).toBe(true)
  })
  it.each([
    ['iPhone installed display mode', 'iPhone', 5, true, false, true, true],
    ['iPad installed legacy mode', 'Macintosh', 5, false, true, true, true],
    ['Android', 'Android', 5, true, false, true, false],
    ['Safari', 'iPhone', 5, false, false, true, false],
    ['touch iPad Safari', 'Macintosh', 5, false, false, true, false],
    ['desktop', 'Macintosh', 0, true, false, false, false],
  ] as const)('cancels only the admitted closed installed-iOS edge start: %s', async (_name, userAgent, maxTouchPoints, displayMode, legacyStandalone, narrow, cancelStart) => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent)
    Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: maxTouchPoints })
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: legacyStandalone })
    vi.stubGlobal('matchMedia', vi.fn(query => ({ matches: query === '(max-width: 760px)' ? narrow : query === '(display-mode: standalone)' && displayMode })))
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value() { this.open = true } },
      close: { configurable: true, value() { this.open = false; this.dispatchEvent(new Event('close')) } },
    })
    const { host } = mountApp()
    const unmount = cleanup
    cleanup = () => { unmount(); Reflect.deleteProperty(navigator, 'maxTouchPoints'); Reflect.deleteProperty(navigator, 'standalone'); Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal'); Reflect.deleteProperty(HTMLDialogElement.prototype, 'close') }
    await nextTick()
    const start = (target: EventTarget, x: number) => {
      const event = new Event('touchstart', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'touches', { value: [{ identifier: 0, clientX: x, clientY: 200 }] })
      target.dispatchEvent(event)
      return event.defaultPrevented
    }
    expect(start(host.querySelector('main')!, 40)).toBe(false)
    const edge = host.querySelector('.conversation-edge')
    if (edge) {
      expect(start(edge, 21)).toBe(false)
      expect(start(edge, 2)).toBe(cancelStart)
      expect(host.querySelector<HTMLDialogElement>('.navigation-sheet')!.open).toBe(false)
      window.dispatchEvent(new Event('touchcancel'))
      const modal = document.createElement('dialog')
      modal.open = true; host.append(modal)
      expect(start(edge, 2)).toBe(false)
      modal.remove()
    } else expect(cancelStart).toBe(false)
    if (narrow) {
      host.querySelector<HTMLButtonElement>('.mobile-menu')!.click()
      await nextTick()
      const sheet = host.querySelector<HTMLDialogElement>('.navigation-sheet')!
      expect(sheet.open).toBe(true)
      expect(start(sheet, 2)).toBe(false)
    }
  })
  it('does not intercept ordinary iOS Safari and removes an installed-PWA drag on auth or breakpoint changes', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('iPhone')
    let installed = false, narrow = true
    let breakpoint = () => {}
    vi.stubGlobal('matchMedia', vi.fn(query => ({
      get matches() { return query === '(max-width: 760px)' ? narrow : query === '(display-mode: standalone)' && installed },
      addEventListener(_type: string, callback: () => void) { if (query === '(max-width: 760px)') breakpoint = callback }, removeEventListener() {},
    })))
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value() { this.open = true } },
      close: { configurable: true, value() { this.open = false; this.dispatchEvent(new Event('close')) } },
    })
    const { host } = mountApp()
    const unmount = cleanup
    cleanup = () => { unmount(); Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal'); Reflect.deleteProperty(HTMLDialogElement.prototype, 'close') }
    await nextTick()
    expect(host.querySelector('.conversation-edge')).toBeNull()
    host.querySelector<HTMLButtonElement>('.mobile-menu')!.click()
    await nextTick()
    const sheet = host.querySelector<HTMLDialogElement>('.navigation-sheet')!
    expect(sheet.open).toBe(true)
    host.querySelector<HTMLButtonElement>('.mobile-close')!.click()
    await nextTick()
    installed = true
    unmount()
    const installedApp = mountApp()
    const installedUnmount = cleanup
    cleanup = () => { installedUnmount(); Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal'); Reflect.deleteProperty(HTMLDialogElement.prototype, 'close') }
    const installedHost = installedApp.host
    await nextTick()
    const installedSheet = installedHost.querySelector<HTMLDialogElement>('.navigation-sheet')!
    const gesture = () => {
      const start = new Event('touchstart', { bubbles: true, cancelable: true })
      Object.defineProperty(start, 'touches', { value: [{ identifier: 0, clientX: 2, clientY: 200 }] })
      installedHost.querySelector('.conversation-edge')!.dispatchEvent(start)
      const move = new Event('touchmove', { cancelable: true })
      Object.defineProperty(move, 'touches', { value: [{ identifier: 0, clientX: 180, clientY: 200 }] })
      window.dispatchEvent(move)
    }
    gesture()
    await nextTick()
    expect(installedSheet.open).toBe(true)
    narrow = false; breakpoint()
    await nextTick()
    expect(installedSheet.open).toBe(false)
    expect(installedHost.querySelector('.conversation-edge')).toBeNull()
    narrow = true; breakpoint()
    await nextTick()
    gesture()
    await nextTick()
    expect(installedSheet.open).toBe(true)
    installedApp.client.state.connection = 'expired'; installedApp.client.state.identity = ''
    await nextTick()
    expect(installedSheet.open).toBe(false)
    expect(installedHost.querySelector('.conversation-edge')).toBeNull()
    expect(installedHost.querySelector('.sign-in-page')).not.toBeNull()
  })
  it('keeps mobile workspace navigation in one drawer and the thread header contextual', async () => {
    window.history.replaceState(null, '', '/?view=agent')
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('matchMedia', vi.fn(query => ({ matches: query === '(max-width: 760px)', addEventListener() {}, removeEventListener() {} })))
    let channel!: AgentChannel
    vi.spyOn(AgentChannel.prototype, 'enable').mockImplementation(async function (this: AgentChannel) { channel = this; this.state.enabled = true })
    const { host, client } = mountApp('ready', 'https://hermes.test')
    client.state.principal = 'alice'; client.state.launchProfile = 'work'
    const unmount = cleanup
    cleanup = () => { unmount(); window.history.replaceState(null, '', '/?view=chat') }
    await nextTick(); await nextTick()
    const header = host.querySelector('.conversation-header')!
    expect(header.querySelector('h1')?.textContent).toBe('Agent')
    expect(header.querySelectorAll('[aria-label="Open navigation"]')).toHaveLength(1)
    expect(host.querySelector('[aria-label="Workspace"]')).toBeNull()
    expect(header.querySelector('[aria-label="Search projects"], [aria-label="New ask"]')).toBeNull()
    channel.state.selected = 'thread'
    await nextTick()
    expect(header.querySelector('[aria-label="Open navigation"]')).toBeNull()
    expect(header.querySelector('[aria-label="Back to Agent"]')).not.toBeNull()
    expect(header.querySelector('h1')?.textContent).toBe('Thread')
    header.querySelector<HTMLButtonElement>('[aria-label="Thread actions"]')!.click(); await nextTick()
    expect([...document.querySelectorAll('[role="menuitem"]')].map(node => node.textContent)).toEqual(['Save for later', 'Open chat'])
  })
  it('puts Agent and Projects in the mobile drawer without creating on navigation', async () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    vi.stubGlobal('matchMedia', vi.fn(query => ({ matches: query === '(max-width: 760px)', addEventListener() {}, removeEventListener() {} })))
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value() { this.open = true } },
      close: { configurable: true, value() { this.open = false; this.dispatchEvent(new Event('close')) } },
    })
    vi.spyOn(AgentChannel.prototype, 'enable').mockImplementation(async function (this: AgentChannel) { this.state.enabled = true })
    const { host, client } = mountApp('ready', 'https://hermes.test')
    client.state.principal = 'alice'; client.state.launchProfile = 'work'
    const create = vi.spyOn(client, 'newChat').mockResolvedValue()
    const unmount = cleanup
    cleanup = () => { unmount(); window.history.replaceState(null, '', '/?view=chat'); Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal'); Reflect.deleteProperty(HTMLDialogElement.prototype, 'close') }
    client.state.draft = 'Keep this draft'
    await nextTick()
    expect(host.querySelector('.app-rail, .more-sheet, .mobile-selector')).toBeNull()
    host.querySelector<HTMLButtonElement>('.mobile-menu')!.click()
    await nextTick()
    const agentButton = host.querySelector<HTMLButtonElement>('.agent-destination')!
    expect(agentButton).not.toBeNull()
    expect(agentButton.compareDocumentPosition(host.querySelector('.drawer-destinations')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(host.querySelector('[aria-label="Memory"], .drawer-new-chat')).toBeNull()
    host.querySelector<HTMLButtonElement>('.drawer-destinations [aria-label="Results"]')!.click()
    await nextTick()
    const selector = host.querySelector<HTMLButtonElement>('.mobile-menu')!
    expect(host.querySelector('.conversation-header h1')?.textContent).toBe('Results')
    selector.click()
    await nextTick()
    const sheet = host.querySelector<HTMLDialogElement>('.navigation-sheet')!
    expect(sheet.open).toBe(true)
    expect(sheet.querySelector('[aria-label="Result jobs"]')).not.toBeNull()
    sheet.querySelector<HTMLButtonElement>('[aria-label="Result jobs"] .session')!.click()
    await nextTick()
    expect(sheet.open).toBe(false)
    sheet.dispatchEvent(new Event('close'))
    await nextTick()
    expect(sheet.open).toBe(false)
    host.querySelector<HTMLButtonElement>('.mobile-menu')!.click()
    await nextTick()
    host.querySelector<HTMLButtonElement>('[aria-label="Projects"]')!.click()
    await nextTick()
    expect(client.state.draft).toBe('Keep this draft')
    expect(client.state.runtime).toBe('runtime')
    expect(client.state.profile).toBe('work')
    expect(create).not.toHaveBeenCalled()
    host.querySelector<HTMLButtonElement>('.mobile-menu')!.click(); await nextTick()
    host.querySelector<HTMLButtonElement>('[aria-label="New project"]')!.click(); await nextTick()
    expect(create).toHaveBeenCalledOnce()
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
  })
  it('opens usage from the mobile header without Account navigation, eager quota or chat-state changes', async () => {
    vi.stubGlobal('matchMedia', vi.fn(query => ({ matches: query === '(max-width: 760px)', addEventListener() {}, removeEventListener() {} })))
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value() { this.open = true } },
      close: { configurable: true, value() { this.open = false; this.dispatchEvent(new Event('close')) } },
    })
    const { host, client } = mountApp()
    const unmount = cleanup
    cleanup = () => { unmount(); Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal'); Reflect.deleteProperty(HTMLDialogElement.prototype, 'close') }
    const quota = vi.spyOn(client, 'providerQuota').mockResolvedValue({ windows: [], details: [] })
    client.state.sessions = [{ id: 'stored', title: 'Saved chat', profile: 'work', pinned: false }]
    const reopen = vi.spyOn(client, 'open').mockResolvedValue()
    Object.assign(client.state, { draft: 'Retain this', identity: 'Fictional operator', modelProviders: [{ slug: 'test', name: 'Test', models: [] }], provider: 'test', images: [{ id: 'image', name: 'fictional.png', dataUrl: 'data:image/png;base64,aA==', mime: 'image/png' }] })
    await nextTick()
    expect(host.querySelector('.sidebar .notification-control, .sidebar .provider-quota, .sidebar-footer')).toBeNull()
    expect(host.querySelector('.account-view')).toBeNull()
    host.querySelector<HTMLButtonElement>('.mobile-menu')!.click()
    await nextTick()
    const sheet = host.querySelector<HTMLDialogElement>('.navigation-sheet')!
    await vi.waitFor(() => expect(sheet.open).toBe(true))
    expect(sheet.querySelector('.drawer-account, .account-identity')).toBeNull()
    expect(sheet.textContent).not.toContain('Fictional operator')
    expect(sheet.textContent).not.toContain('Sign out')
    expect(sheet.querySelector('[aria-label="Account"], .drawer-footer')).toBeNull()
    sheet.querySelector<HTMLButtonElement>('[aria-label="Close navigation"]')!.click()
    await nextTick()
    expect(sheet.open).toBe(false)
    expect(host.querySelector('.conversation-header h1')?.textContent).toBe('Synthetic conversation')
    expect(host.querySelectorAll('.notification-control')).toHaveLength(0)
    expect(quota).not.toHaveBeenCalled()
    host.querySelector<HTMLButtonElement>('[aria-label="Usage"]')!.click()
    await vi.waitFor(() => expect(quota).toHaveBeenCalledExactlyOnceWith('test', 'work'))
    expect(document.querySelector('.usage-popover')?.textContent).toContain('Fictional operator')
    document.querySelector<HTMLButtonElement>('[aria-label="Close usage"]')!.click(); await nextTick()
    host.querySelector<HTMLButtonElement>('.mobile-menu')!.click()
    await nextTick()
    const saved = [...sheet.querySelectorAll<HTMLButtonElement>('.session-row .session')].find(button => button.textContent?.includes('Saved chat'))!
    saved.click()
    await nextTick()
    expect(reopen).not.toHaveBeenCalled()
    expect(sheet.open).toBe(false)
    expect(host.querySelector('.conversation-heading h1')?.textContent).toBe('Synthetic conversation')
    expect(client.state.draft).toBe('Retain this')
    expect(client.state.images).toHaveLength(1)
    expect([client.state.selected, client.state.runtime, client.state.profile]).toEqual(['stored', 'runtime', 'work'])
    host.querySelector<HTMLButtonElement>('.mobile-menu')!.click()
    await vi.waitFor(() => expect(sheet.open).toBe(true))
    client.state.connection = 'expired'; client.state.identity = ''
    await nextTick()
    expect(host.querySelector('.sign-in-page')).not.toBeNull()
    expect(sheet.open).toBe(false)
  })
  it('keeps processes beside pinned tasks, collapsed by default with individual output and Stop controls', async () => {
    const { host, client } = mountApp()
    client.state.processes = [{ id: 'p', command: 'sleep 100', status: 'running', uptime: 12, output: '<script>inert</script>\nready' }]
    client.state.tasks = [{ key: 'child', goal: 'Check logs', status: 'running' }]
    const stopProcess = vi.spyOn(client, 'stopProcess').mockResolvedValue()
    const stopAssistant = vi.spyOn(client, 'stop').mockResolvedValue()
    client.state.running = true
    await nextTick()
    const panel = host.querySelector<HTMLDetailsElement>('.composer-footer .chat-processes')!
    expect(panel).not.toBeNull()
    expect(panel.open).toBe(false)
    expect(panel.querySelector('summary')?.textContent).toContain('1 running process')
    expect(host.querySelector('.pinned-tasks')).not.toBeNull()
    panel.open = true
    expect(panel.textContent).toContain('sleep 100')
    expect(panel.textContent).toContain('12s')
    const output = panel.querySelector<HTMLDetailsElement>('.process-output')!
    expect(output.open).toBe(false)
    expect(output.querySelector('summary')?.textContent).toBe('View output')
    output.open = true
    expect(output.querySelector('pre')?.textContent).toContain('<script>inert</script>')
    expect(output.querySelector('script')).toBeNull()
    panel.querySelector<HTMLButtonElement>('button')!.click()
    expect(stopProcess).toHaveBeenCalledExactlyOnceWith('p')
    expect(stopAssistant).not.toHaveBeenCalled()
    host.querySelector<HTMLButtonElement>('.composer .stop')!.click()
    expect(stopAssistant).toHaveBeenCalledOnce()
    client.state.identity = 'Synthetic account'
    client.state.connection = 'reconnecting'
    await nextTick()
    expect(panel.querySelector<HTMLButtonElement>('button')?.disabled).toBe(true)
    vi.restoreAllMocks()
  })

  it('renders independent foreground and background indicators beside unread replies and pins', async () => {
    const { host, client } = mountApp()
    client.state.sessions = [{ id: 'stored', title: 'Current chat', profile: 'work' }]
    client.state.unreadReplies = [{ id: 'stored', profile: 'work' }]
    client.state.processes = [
      { id: 'a', command: 'sleep', status: 'running', uptime: 1, output: '' },
      { id: 'b', command: 'sleep', status: 'running', uptime: 1, output: '' },
      { id: 'unknown', command: 'sleep', status: 'unknown', uptime: 1, output: '' },
    ]
    await nextTick()
    const row = host.querySelector('.session-row')!
    const label = '2 background processes running'
    expect(row.querySelector('.session-process-indicator')?.getAttribute('aria-label')).toBe(label)
    expect(row.querySelector('.session-indicator')).toBeNull()
    expect(row.querySelector('.unread-reply')).not.toBeNull()
    expect(row.querySelector('[aria-label="Pin project"]')).not.toBeNull()
    client.state.running = true
    await nextTick()
    expect(row.querySelector('.session-indicator')?.getAttribute('aria-label')).toBe('Running')
    expect(row.querySelector('.session-process-indicator')).not.toBeNull()
    client.state.approvals = [{ request_id: 'approval' }]
    await nextTick()
    expect(row.querySelector('.session-indicator.waiting')?.getAttribute('aria-label')).toBe('Waiting for input')
    expect(row.querySelector('.session-process-indicator')).not.toBeNull()
    client.state.running = false
    await nextTick()
    expect(row.querySelector('.session-indicator')).toBeNull()
    expect(row.querySelector('.session-process-indicator')).not.toBeNull()
    client.state.approvals = []
    client.state.processes = client.state.processes.filter(process => process.status === 'unknown')
    await nextTick()
    expect(row.querySelector('.session-indicator, .session-process-indicator')).toBeNull()
  })

  it('shares live activity and unread marks between the mobile picker and search switcher', async () => {
    vi.spyOn(HermesApi.prototype, 'sessions').mockResolvedValue({ sessions: [], total: 0 })
    vi.spyOn(HermesApi.prototype, 'setPinned').mockResolvedValue()
    vi.spyOn(HermesApi.prototype, 'session').mockResolvedValue({ id: 'stored', profile: 'work', pinned: true })
    vi.stubGlobal('matchMedia', vi.fn(query => ({ matches: query === '(max-width: 760px)', addEventListener() {}, removeEventListener() {} })))
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value() { this.open = true } },
      close: { configurable: true, value() { this.open = false; this.dispatchEvent(new Event('close')) } },
    })
    const { host, client } = mountApp('ready', window.location.origin)
    const unmount = cleanup
    cleanup = () => {
      unmount()
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
    }
    client.state.sessions = [{ id: 'stored', title: 'Fictional active chat', profile: 'work' }]
    client.state.running = true
    client.state.unreadReplies = [{ id: 'stored', profile: 'work' }]
    client.state.processes = [{ id: 'process', command: 'sleep', status: 'running', uptime: 1, output: '' }]
    vi.spyOn(client, 'searchConversations').mockImplementation(query => { client.state.searchQuery = query })
    await nextTick()
    host.querySelector<HTMLButtonElement>('[aria-label="Open navigation"]')!.click()
    await nextTick()
    const sheet = host.querySelector<HTMLDialogElement>('.navigation-sheet')!
    expect(sheet.open).toBe(true)
    await vi.waitFor(() => expect(sheet.querySelector('[aria-label="Unpin project"]')).not.toBeNull())
    sheet.querySelector<HTMLButtonElement>('[aria-label="Search projects"]')!.click()
    await nextTick()
    const option = host.querySelector('.conversation-switcher [role="option"]')!
    const row = sheet.querySelector('.session-row')!
    for (const target of [option, row]) {
      expect(target.querySelector('[aria-label="Running"]')).not.toBeNull()
      expect(target.querySelector('[aria-label="Background process running"]')).not.toBeNull()
      expect(target.querySelector('[aria-label="Unread response"]')).not.toBeNull()
    }
    expect(option.querySelector('[aria-label="Pinned chat"]')).not.toBeNull()
    expect(option.querySelector('button')).toBeNull()
    expect(sheet.open).toBe(false)
    const switcherDialog = host.querySelector<HTMLDialogElement>('.conversation-switcher')!
    await vi.waitFor(() => expect(document.activeElement).toBe(switcherDialog.querySelector('input')))
    client.state.requests = [{ id: 'question', method: 'clarification', params: {} }]
    await nextTick()
    for (const target of [option, row]) {
      expect(target.querySelector('[aria-label="Waiting for input"]')).not.toBeNull()
      expect(target.querySelector('[aria-label="Background process running"]')).not.toBeNull()
    }
    client.state.running = false
    client.state.requests = []
    client.state.processes[0]!.status = 'unknown'
    client.state.unreadReplies = []
    await nextTick()
    for (const target of [option, row]) expect(target.querySelector('.session-indicator, .session-process-indicator, .unread-reply')).toBeNull()
    switcherDialog.querySelector<HTMLButtonElement>('[aria-label="Close project switcher"]')!.click()
    await nextTick()
    expect(switcherDialog.open).toBe(false)
    expect(sheet.open).toBe(false)
    expect(document.activeElement).toBe(host.querySelector('[aria-label="Open navigation"]'))
  })

  it('renders safe user Markdown without changing its source text', async () => {
    const { host, client } = mountApp()
    const text = '**Safe** <script>alert(1)</script> <img src=x onerror=alert(1)> [Unsafe](javascript:alert(1))'
    client.state.messages = [{ key: 'question', role: 'user', text }]
    await nextTick()
    const message = host.querySelector('.message.user')!
    expect(message.getAttribute('aria-label')).toBe('You')
    expect(message.querySelector('strong')?.textContent).toBe('Safe')
    expect(message.querySelector('script, img, [onerror], a')).toBeNull()
    expect(message.textContent).toContain('<script>alert(1)</script>')
    expect(client.state.messages[0]?.text).toBe(text)
  })

  it.each(['**Image caption**', ''])('preserves user image attachments with caption %j', async text => {
    const { host, client } = mountApp()
    const source = 'data:image/png;base64,aGVsbG8='
    client.state.messages = [{ key: 'question', role: 'user', text, images: [source] }]
    await vi.waitFor(() => expect(host.querySelector('.message.user .user-images img')?.getAttribute('src')).toBe(source))
    expect(host.querySelectorAll('.message.user img')).toHaveLength(1)
    expect(host.querySelector('.message.user strong')?.textContent).toBe(text ? 'Image caption' : undefined)
  })

  it('places Results between Chat and Jobs, filters from its sidebar, and manages the exact loaded job', async () => {
    vi.spyOn(CronApi.prototype, 'profile').mockResolvedValue('work')
    vi.spyOn(CronApi.prototype, 'jobs').mockResolvedValue([{ id: 'a', name: 'First job' }, { id: 'b', name: 'Exact job' }])
    const runs = vi.spyOn(CronApi.prototype, 'runs').mockImplementation(async (_owner, id) => ({ runs: [{ id: `run-${id}`, started_at: id === 'b' ? 200 : 100, ended_at: 210 }], limit: 20 }))
    vi.spyOn(CronApi.prototype, 'history').mockImplementation(async id => ({ session_id: id, messages: [{ id: 1, role: 'assistant', content: 'Readable result' }], pagination: { offset: 0, returned: 1, limit: 50 } }))
    const { host, client } = mountApp()
    await nextTick()
    expect([...host.querySelectorAll('.workspace-switcher option')].map(option => (option as HTMLOptionElement).value)).toEqual(['chat', 'results', 'cron'])
    expect(host.querySelector('.app-rail')).toBeNull()
    chooseWorkspace(host, 'results')
    await vi.waitFor(() => expect(host.textContent).toContain('Readable result'))
    const manageJob = () => [...host.querySelectorAll<HTMLButtonElement>('.result-card footer button')].find(button => button.textContent?.trim() === 'Manage job')!.click()
    const nav = host.querySelector('nav[aria-label="Result jobs"]')!
    expect(nav.querySelector('[aria-current="page"]')?.textContent).toContain('All results')
    const jobButton = [...nav.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Exact job'))!
    jobButton.click(); await nextTick()
    expect(host.querySelectorAll('.result-card')).toHaveLength(1)
    expect(nav.querySelector('[aria-current="page"]')?.textContent).toContain('Exact job')
    const draft = host.querySelector<HTMLTextAreaElement>('textarea')!
    draft.value = 'Unsent draft'; draft.dispatchEvent(new Event('input'))
    runs.mockClear()
    manageJob()
    await vi.waitFor(() => expect(runs).toHaveBeenCalledWith('work', 'b', 20))
    await vi.waitFor(() => expect(host.querySelector('.cron-job-heading')?.textContent).toContain('Exact job'))
    expect(runs).not.toHaveBeenCalledWith('work', 'a', 20)
    const workspace = host.querySelector<HTMLSelectElement>('[aria-label="Workspace"]')!
    workspace.value = 'chat'; workspace.dispatchEvent(new Event('change')); await nextTick()
    expect(draft.value).toBe('Unsent draft')
    expect(client.state.selected).toBe('stored')
    vi.restoreAllMocks()
  })
  it('keeps one composer row and remeasures wrapping when crossing the desktop breakpoint', async () => {
    const media = Object.assign(new EventTarget(), { matches: false })
    vi.stubGlobal('matchMedia', vi.fn(query => query === '(max-width: 760px)' ? media : { matches: false }))
    const { host, client } = mountApp()
    await nextTick()
    const input = host.querySelector<HTMLTextAreaElement>('#prompt')!
    Object.defineProperty(input, 'scrollHeight', { get: () => media.matches ? 58 : 29 })
    client.state.draft = 'Retain this draft'
    await nextTick()
    expect(input.rows).toBe(1)
    expect(input.style.height).toBe('29px')
    media.matches = true
    media.dispatchEvent(new Event('change')); await nextTick()
    expect(input.rows).toBe(1)
    expect(input.style.height).toBe('58px')
    media.matches = false
    media.dispatchEvent(new Event('change')); await nextTick()
    expect(input.rows).toBe(1)
    expect(input.style.height).toBe('29px')
    expect(input.value).toBe('Retain this draft')
  })

  it('fits the application to the keyboard viewport and releases its listeners on unmount', async () => {
    const viewport = Object.assign(new EventTarget(), { height: 844, offsetTop: 0, scale: 1 })
    vi.stubGlobal('visualViewport', viewport)
    mountApp()
    await nextTick()
    const style = document.documentElement.style
    expect(style.getPropertyValue('--app-height')).toBe('844px')
    Object.assign(viewport, { height: 500, offsetTop: 44 })
    viewport.dispatchEvent(new Event('resize'))
    expect(style.getPropertyValue('--app-height')).toBe('500px')
    viewport.offsetTop = 20
    viewport.dispatchEvent(new Event('scroll'))
    expect(style.getPropertyValue('--app-top')).toBe('20px')
    cleanup()
    cleanup = () => {}
    viewport.dispatchEvent(new Event('resize'))
    expect(style.getPropertyValue('--app-height')).toBe('')
    expect(style.getPropertyValue('--app-top')).toBe('')
  })

  it('preserves the layout while pinch zoom pans a smaller visual viewport', async () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener() {}, removeEventListener() {} })))
    vi.stubGlobal('innerHeight', 844)
    vi.stubGlobal('innerWidth', 390)
    const viewport = Object.assign(new EventTarget(), { height: 844, offsetTop: 0, scale: 1 })
    vi.stubGlobal('visualViewport', viewport)
    const { host } = mountApp()
    await nextTick()
    const input = host.querySelector<HTMLTextAreaElement>('#prompt')!
    input.focus(); await nextTick()
    Object.assign(viewport, { height: 422, offsetTop: 100, scale: 2 })
    viewport.dispatchEvent(new Event('resize'))
    viewport.dispatchEvent(new Event('scroll'))
    expect(document.documentElement.style.getPropertyValue('--app-height')).toBe('844px')
    expect(document.documentElement.style.getPropertyValue('--app-top')).toBe('0px')
    // Rotation changes the unoccluded baseline even while an external keyboard is focused.
    vi.stubGlobal('innerWidth', 700)
    vi.stubGlobal('innerHeight', 390)
    Object.assign(viewport, { height: 390, offsetTop: 0, scale: 1 })
    window.dispatchEvent(new Event('resize')); await nextTick()
    expect(document.documentElement.style.getPropertyValue('--app-height')).toBe('390px')
    vi.stubGlobal('innerHeight', 200)
    viewport.height = 200
    viewport.dispatchEvent(new Event('resize')); await nextTick()
  })

  it('pins a chat on Hermes without opening it and displays a separate pinned group', async () => {
    let pinned = false
    vi.spyOn(HermesApi.prototype, 'sessions').mockResolvedValue({ sessions: [], total: 0 })
    const update = vi.spyOn(HermesApi.prototype, 'setPinned').mockImplementation(async (_id, value) => { pinned = value })
    vi.spyOn(HermesApi.prototype, 'session').mockImplementation(async (id, profile) => ({ id, profile, pinned: id === 'another' && pinned }))
    const open = vi.spyOn(ChatClient.prototype, 'open').mockResolvedValue()
    const { host, client } = mountApp('ready', window.location.origin)
    client.state.sessions = [{ id: 'stored', title: 'Synthetic conversation', profile: 'work' }, { id: 'another', title: 'Another chat', profile: 'work' }]
    await nextTick()
    const row = [...host.querySelectorAll<HTMLElement>('.session-row')].find(row => row.textContent?.includes('Another chat'))!
    row.querySelector<HTMLButtonElement>('[aria-label="Pin project"]')!.click()
    await nextTick()
    expect(open).not.toHaveBeenCalled()
    const groups = host.querySelectorAll('.session-group')
    expect(groups[0]?.getAttribute('aria-label')).toBe('Pinned')
    expect([...groups].map(group => group.getAttribute('aria-label'))).toEqual(['Pinned', 'Recents'])
    expect(groups[0]?.textContent).toContain('Another chat')
    expect(groups[1]?.textContent).not.toContain('Another chat')
    await vi.waitFor(() => expect(groups[0]!.querySelector<HTMLButtonElement>('[aria-label="Unpin project"]')?.disabled).toBe(false))
    expect(update).toHaveBeenCalledWith('another', true, 'work', expect.any(Function))
    expect(localStorage.getItem('agora.pinned-conversations')).toBeNull()
    groups[0]!.querySelector<HTMLButtonElement>('[aria-label="Unpin project"]')!.click()
    await nextTick()
    expect(host.querySelector('[aria-label="Pinned"]')).toBeNull()
  })

  it('removes the Memory workspace while preserving explicit safe inline memory approvals', async () => {
    const approve = vi.spyOn(ChatClient.prototype, 'approve').mockResolvedValue()
    const { host, client } = mountApp()
    client.state.draft = 'An unsent message'
    client.state.approvals = [{ request_id: 'memory-one', description: 'Save to memory: add to user profile', command: 'I prefer concise answers.\n<img src=x onerror=alert(1)>', choices: ['once', 'deny'] }]
    await nextTick()
    expect(host.querySelector('[aria-label="Memory"], [aria-label="Memory sections"], .memory-view, .memory-state-view')).toBeNull()
    const memory = host.querySelector('.transcript .memory-approval')!
    expect(memory.querySelector('.memory-proposal')?.textContent).toContain('I prefer concise answers.')
    expect(memory.querySelector('img')).toBeNull()

    expect(approve).not.toHaveBeenCalled()
    memory.querySelector<HTMLButtonElement>('.memory-actions .primary')!.click()
    expect(approve).toHaveBeenCalledWith(expect.objectContaining({ request_id: 'memory-one' }), 'once')
    expect(client.state.draft).toBe('An unsent message')
    expect(host.querySelector('[aria-label="Session history"]')).not.toBeNull()
    expect(host.querySelector('[aria-label="Memory sections"]')).toBeNull()

  })

  it('keeps inline memory decisions bound to the original server request without a Memory workspace', async () => {
    const answer = vi.spyOn(ChatClient.prototype, 'answer').mockResolvedValue()
    const approve = vi.spyOn(ChatClient.prototype, 'approve').mockResolvedValue()
    const { host, client } = mountApp()
    const approval = { request_id: 'memory-one', description: 'Save to memory: add to memory', command: 'Complete proposed change', choices: ['once', 'deny'] }
    client.state.approvals = [approval]
    client.state.requests = [{ id: 'server-request', method: 'approval', params: { ...approval, session_id: 'runtime' } }]
    await nextTick()
    expect(host.querySelectorAll('.transcript .memory-approval')).toHaveLength(1)
    host.querySelector<HTMLButtonElement>('.transcript .memory-approval .memory-actions button')!.click()
    expect(answer).toHaveBeenCalledWith(expect.objectContaining({ id: 'server-request' }), { choice: 'deny' })
    expect(approve).not.toHaveBeenCalled()

  })

  it('shows one command approval card for both transports and waits for an explicit decision', async () => {
    const answer = vi.spyOn(ChatClient.prototype, 'answer').mockResolvedValue()
    const approve = vi.spyOn(ChatClient.prototype, 'approve').mockResolvedValue()
    const { host, client } = mountApp()
    const approval = { request_id: 'command-one', command: 'rm -rf build', description: 'Deletes files', choices: ['once', 'deny'] }
    client.state.running = true
    client.state.approvals = [approval]
    client.state.requests = [{ id: 'server-one', method: 'approval', params: { ...approval, session_id: 'runtime' } }]
    await nextTick()
    expect(host.querySelectorAll('.command-approval')).toHaveLength(1)
    expect(host.querySelector('.command-approval pre')?.textContent).toBe('rm -rf build')
    expect(host.querySelector('.activity')?.textContent).toContain('Waiting for your approval or input')
    expect(answer).not.toHaveBeenCalled()
    expect(approve).not.toHaveBeenCalled()
    host.querySelector<HTMLButtonElement>('.command-approval .primary')!.click()
    expect(answer).toHaveBeenCalledWith(expect.objectContaining({ id: 'server-one' }), { choice: 'once' })
    client.state.requests = []
    await nextTick()
    host.querySelector<HTMLButtonElement>('.command-approval .primary')!.click()
    expect(approve).toHaveBeenCalledWith(expect.objectContaining({ request_id: 'command-one' }), 'once')
  })

  it('shows collapsed turn activity with live reasoning and safely readable content', async () => {
    const { host, client } = mountApp()
    client.state.running = true
    client.state.messages = [
      { key: 'user', role: 'user', text: 'Inspect this' },
      { key: 'reason', role: 'assistant', text: '', reasoning: { text: '**Review**\n\n<img src=x onerror=alert(1)>\n\n[unsafe](javascript:alert(1))', active: true } },
    ]
    await nextTick()
    const trace = host.querySelector<HTMLDetailsElement>('.turn-activity')!
    expect(trace.open).toBe(false)
    expect(trace.querySelector('summary')?.textContent).toContain('Thinking…')
    expect(host.querySelector('.message-author .session-indicator')).not.toBeNull()
    expect(trace.querySelector('.session-indicator')).toBeNull()
    trace.querySelector('summary')!.click()
    expect(trace.open).toBe(true)
    expect(trace.querySelector('.activity-reasoning')?.textContent).toContain('<img src=x')
    expect(trace.querySelector('strong')?.textContent).toBe('Review')
    expect(trace.querySelector('a[href^="javascript:"]')).toBeNull()
    expect(trace.querySelector('img')).toBeNull()
    client.state.messages[1]!.reasoning!.active = false
    client.state.messages[1]!.text = 'The answer'
    client.state.running = false
    await nextTick()
    expect(trace.querySelector('.session-indicator')).toBeNull()
    expect(trace.open).toBe(true)
    expect(host.textContent).toContain('The answer')
    expect(trace.textContent).not.toContain('The answer')
    expect(host.querySelector('.message.assistant .message-block > .markdown')?.textContent?.trim()).toBe('The answer')
    trace.open = false
    expect(host.querySelector('.message.assistant .message-block > .markdown')?.closest('details')).toBeNull()
  })

  it('keeps the assistant header present while the first thinking status arrives before reasoning text', async () => {
    const { host, client } = mountApp()
    client.state.running = true
    client.state.messages = [{ key: 'user', role: 'user', text: 'Check the fixture' }, { key: 'live', role: 'assistant', text: '' }]
    await nextTick()
    const author = host.querySelector('.message.assistant .message-author')
    expect(author?.textContent).toBe('Hermes')
    client.state.activity = 'Thinking about the fixture'
    await nextTick()
    expect(host.querySelector('.message.assistant .message-author')).toBe(author)
    client.state.messages[1]!.reasoning = { text: 'Checking the first step', active: true }
    await nextTick()
    expect(host.querySelector('.message.assistant .message-author')).toBe(author)
    client.state.messages[1]!.text = 'Checking the files.'
    await nextTick()
    expect(host.querySelector('.message.assistant .message-author')).toBe(author)
  })

  it.each([false, true])('retains the activity disclosure choice through history keys with a trailing task group: %s', async trailingTask => {
    const { host, client } = mountApp()
    client.state.running = true
    client.state.messages = [
      { key: 'user', rowId: 1, role: 'user', text: 'Check the fixture' },
      { key: 'live', role: 'assistant', text: 'Checking.', reasoning: { text: 'Reviewing the fixture', active: true } },
    ]
    if (trailingTask) client.state.tasks = [{ key: 'finished-child', goal: 'Review a part of the fixture', status: 'completed', summary: 'Child result', completedAfter: { key: 'live', role: 'assistant', text: 'Checking.' } }]
    await nextTick()
    host.querySelector<HTMLDetailsElement>('.turn-activity')!.querySelector('summary')!.click()
    await new Promise(resolve => setTimeout(resolve, 0))
    client.state.running = false
    client.state.messages = [
      { key: 'row-1', rowId: 1, role: 'user', text: 'Check the fixture' },
      { key: 'row-2', rowId: 2, role: 'assistant', text: 'Done.', reasoning: { text: 'Reviewing the fixture', active: false } },
    ]
    await nextTick()
    const log = host.querySelector<HTMLDetailsElement>('.turn-activity')!
    expect(log.open).toBe(true)
    log.querySelector('summary')!.click()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(log.open).toBe(false)
    client.state.messages.push({ key: 'new-user', rowId: 3, role: 'user', text: 'Check the fixture' }, { key: 'new-live', role: 'assistant', text: '', reasoning: { text: 'A new turn', active: true } })
    client.state.running = true
    await nextTick()
    expect([...host.querySelectorAll<HTMLDetailsElement>('.turn-activity')].map(log => log.open)).toEqual([false, false])
  })

  it('keeps ordered activity separate from prose and never makes history live', async () => {
    const { host, client } = mountApp()
    client.state.messages = [
      { key: 'u1', role: 'user', text: 'Review the fictional release' },
      { key: 'a1', role: 'assistant', text: 'I’ll inspect the release notes.', reasoning: { text: 'First reasoning', active: true } },
      { key: 't1', role: 'tool', name: 'read_file', text: 'error is a literal example, not a failure', tool: { id: 'one', status: 'completed', duration: 0.3, args: 'notes.md', summary: 'Read notes' } },
      { key: 'a2', role: 'assistant', text: 'The notes match. Checking tests next.', reasoning: { text: 'Second reasoning', active: false } },
      { key: 't2', role: 'tool', name: 'terminal', text: '12 passed', tool: { id: 'two', status: 'completed', duration: 1.2 } },
      { key: 'a3', role: 'assistant', text: 'The release is ready.' },
      { key: 'u2', role: 'user', text: 'Anything else?' },
      { key: 'a4', role: 'assistant', text: '', reasoning: { text: 'Current reasoning', active: true } },
    ]
    client.state.running = true
    await nextTick()
    const turns = host.querySelectorAll('.message.assistant')
    const logs = host.querySelectorAll<HTMLDetailsElement>('.turn-activity')
    expect(logs).toHaveLength(2)
    expect(logs[0]!.open).toBe(false)
    expect(logs[0]!.querySelector('summary')!.textContent).toBe('Activity · 2 tool calls')
    expect(logs[0]!.querySelector('[role=status]')).toBeNull()
    expect(logs[1]!.querySelector('summary')!.textContent).toContain('Thinking…')
    expect(host.querySelector('.thinking-trace, .tool-group:not(.task-result)')).toBeNull()
    expect(turns[0]!.classList.contains('separate-author')).toBe(false)
    expect([...turns[0]!.querySelectorAll('.message-block > .markdown')].map(node => node.textContent?.trim())).toEqual(['I’ll inspect the release notes.', 'The notes match. Checking tests next.', 'The release is ready.'])
    logs[0]!.querySelector('summary')!.click()
    expect([...logs[0]!.querySelectorAll('.activity-entry > summary')].map(node => node.textContent)).toEqual(['Reasoning', 'read_fileCompleted · 0.3s', 'Reasoning', 'terminalCompleted · 1.2s'])
    expect(logs[0]!.textContent).toContain('First reasoning')
    expect(logs[0]!.textContent).toContain('Second reasoning')
    expect(logs[0]!.textContent).toContain('notes.md')
    expect(logs[0]!.textContent).toContain('Read notes')
    logs[0]!.querySelector('summary')!.click()
    expect(logs[0]!.open).toBe(false)
    logs[0]!.querySelector('summary')!.click()
    expect(logs[0]!.open).toBe(true)
    client.state.running = false
    client.state.messages[7]!.text = 'No.'
    await nextTick()
    expect(logs[0]!.open).toBe(true)
    expect(logs[1]!.querySelector('summary')!.textContent).toBe('Activity')
    expect(host.querySelector('.turn-activity [role=status]')).toBeNull()
    expect(host.querySelector('.command-approval')).toBeNull()
    client.state.error = 'Fictional request failed. Retry explicitly.'
    client.state.approvals = [{ request_id: 'visible-approval', command: 'publish fixture', choices: ['once', 'deny'] }]
    client.state.requests = [{ id: 'visible-question', method: 'clarify', params: { questions: [{ qid: 'fixture', question: 'Which fixture should I use?', choices: ['A', 'B'] }] } }]
    await nextTick()
    expect(host.querySelector('.command-approval')?.closest('.turn-activity')).toBeNull()
    expect(host.querySelector('.command-approval')?.textContent).toContain('publish fixture')
    expect(host.querySelector('.request-card')?.closest('.turn-activity')).toBeNull()
    expect(host.querySelector('.request-card')?.textContent).toContain('Which fixture should I use?')
    expect(host.textContent).toContain('Fictional request failed. Retry explicitly.')
    expect(host.querySelector('.turn-activity')?.textContent).not.toContain('Fictional request failed')
  })

  it('shows the current operation in a single expandable activity log', async () => {
    const { host, client } = mountApp()
    client.state.running = true
    client.state.messages = [
      { key: 'user', role: 'user', text: 'Check the project' },
      { key: 'first', role: 'tool', name: 'read_file', text: 'Read README', tool: { id: 'one', status: 'completed', duration: 0.2 } },
      { key: 'second', role: 'tool', name: 'terminal', text: '', tool: { id: 'two', status: 'running', context: 'npm test <img src=x>', args: '{"command":"npm test"}' } },
    ]
    await nextTick()
    const group = host.querySelector<HTMLDetailsElement>('.turn-activity')!
    expect(group.querySelector('summary')?.textContent).toContain('Running terminal')
    expect(group.querySelector('summary')?.textContent).toContain('terminal · npm test')
    expect(host.querySelector('.message-author .session-indicator')).not.toBeNull()
    expect(group.querySelector('.session-indicator')).toBeNull()
    expect(group.querySelector('img')).toBeNull()
    expect(host.querySelector('.thinking')).toBeNull()
    expect(host.querySelector('.activity')).toBeNull()
    group.open = true
    expect(group.querySelector('.tool-arguments pre')?.textContent).toContain('npm test')
    expect(group.textContent).toContain('Waiting for output…')
    client.state.messages[2]!.tool!.status = 'completed'
    client.state.messages[2]!.text = 'Tests passed'
    await nextTick()
    expect(group.open).toBe(true)
    expect(group.querySelector('summary')?.textContent).toContain('Working…')
    expect(group.textContent).toContain('Tests passed')
    expect(group.textContent).toContain('Completed · 0.2s')
    expect(host.querySelector('.activity')).toBeNull()
    client.state.running = false
    await nextTick()
    expect(host.querySelector('.activity')).toBeNull()
  })

  it('routes Agent keyboard search to its exact thread and closes it on scope loss without touching project search', async () => {
    window.history.replaceState(null, '', '/?view=agent')
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value() { this.open = true } },
      close: { configurable: true, value() { this.open = false; this.dispatchEvent(new Event('close')) } },
    })
    vi.spyOn(AgentChannel.prototype, 'enable').mockImplementation(async function (this: AgentChannel) {
      this.state.enabled = true
      this.state.entries = [{ id: 'accepted', order: 1, created: 1, ask: 'Original accepted ask' }]
    })
    const openAgent = vi.spyOn(AgentChannel.prototype, 'open').mockResolvedValue()
    const { host, client } = mountApp('ready', 'https://hermes.test')
    Object.assign(client.state, { principal: 'alice', launchProfile: 'work', searchQuery: 'project filter', draft: 'Project draft' })
    const openClassic = vi.spyOn(client, 'open').mockResolvedValue()
    const unmount = cleanup
    cleanup = () => {
      unmount(); window.history.replaceState(null, '', '/')
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal'); Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
    }
    await nextTick(); await nextTick()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }))
    await nextTick()
    const palette = host.querySelector<HTMLDialogElement>('.conversation-switcher')!
    expect(palette.getAttribute('aria-label')).toBe('Search Agent threads')
    const option = palette.querySelector<HTMLElement>('[role="option"]')!
    expect(option.textContent).toContain('Original accepted ask')
    option.click(); await nextTick()
    expect(openAgent).toHaveBeenCalledExactlyOnceWith('accepted')
    expect(openClassic).not.toHaveBeenCalled()
    expect([client.state.searchQuery, client.state.draft]).toEqual(['project filter', 'Project draft'])
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true }))
    await nextTick()
    expect(palette.open).toBe(true)
    client.state.connection = 'expired'
    await nextTick()
    expect(palette.open).toBe(false)
    option.click()
    expect(openAgent).toHaveBeenCalledTimes(1)
  })
  it('switches conversations with Command/Ctrl K and restores the previous search and draft on close', async () => {
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value() { this.setAttribute('open', '') } },
      close: { configurable: true, value() { this.removeAttribute('open'); this.dispatchEvent(new Event('close')) } },
    })
    const { host, client } = mountApp()
    const unmount = cleanup
    cleanup = () => {
      unmount()
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
    }
    client.state.sessions = [{ id: 'first', title: 'Deployment notes', profile: 'work' }, { id: 'second', title: 'Garden plans', profile: 'work' }]
    client.state.draft = 'Unsent question'
    client.state.searchQuery = 'deployment'
    const search = vi.spyOn(client, 'searchConversations').mockImplementation(query => { client.state.searchQuery = query })
    const open = vi.spyOn(client, 'open').mockResolvedValue()
    await nextTick()
    const composer = host.querySelector<HTMLTextAreaElement>('textarea')!
    composer.focus()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, cancelable: true }))
    await nextTick()
    const palette = host.querySelector<HTMLDialogElement>('.conversation-switcher')!
    const input = palette.querySelector<HTMLInputElement>('input')!
    expect(palette.open).toBe(true)
    expect(document.activeElement).toBe(input)
    expect(palette.querySelectorAll('[role="option"]')).toHaveLength(2)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    await nextTick()
    expect(input.getAttribute('aria-activedescendant')).toBe('switcher-option-1')
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await nextTick()
    expect(open).toHaveBeenCalledWith('second', 'work')
    expect(palette.open).toBe(false)
    expect(search).toHaveBeenLastCalledWith('deployment')
    expect(document.activeElement).toBe(composer)
    expect(client.state.draft).toBe('Unsent question')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, cancelable: true }))
    await nextTick()
    input.value = 'garden'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(palette.querySelectorAll('[role="option"]')).toHaveLength(1)
    expect(palette.textContent).toContain('Garden plans')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, cancelable: true }))
    await nextTick()
    expect(palette.open).toBe(false)
    expect(client.state.searchQuery).toBe('deployment')
  })
  it.each(['running', 'unknown', 'tail-anchored'])('recovers a cached %s orphan before unrelated latest replies', async retained => {
    const { host, client } = mountApp()
    const latest = { key: 'row-20', rowId: 20, role: 'assistant', text: 'Unrelated Paperless answer' }
    client.state.tasks = [{
      key: 'old-child', delegationId: 'old-batch', delegationKey: 'old-batch:0', goal: 'Old password workspace', status: retained === 'running' ? 'running' : 'unknown',
      ...(retained === 'tail-anchored' ? { completedAfter: latest } : {}),
    }]
    vi.spyOn(HermesApi.prototype, 'history').mockImplementation(async id => ({
      session_id: id, profile: 'work', messages: [{ id: 20, role: 'assistant', content: latest.text }],
      pagination: { returned: 1, offset: 0, limit: 50 },
    }))
    let transport!: Gateway
    vi.spyOn(Gateway.prototype, 'request').mockImplementation(async function (this: Gateway, method, params) {
      transport = this
      if (method === 'session.resume') return { session_id: `runtime-${params?.session_id}`, stored_session_id: params?.session_id, info: { running: false } }
      if (method === 'approval.pending') return { approvals: [] }
      if (method === 'subagent.list') return { subagents: [] }
      if (method === 'model.options') return { providers: [], model: '', provider: '' }
      return { value: 'medium' }
    })
    await client.open('another', 'work')
    await client.open('stored', 'work')
    await vi.waitFor(() => expect(client.state.tasks[0]?.status).toBe('unknown'))
    await nextTick()
    const transcript = host.querySelector('.transcript')!
    if (retained === 'tail-anchored') {
      expect(transcript.textContent!.indexOf(latest.text)).toBeLessThan(transcript.textContent!.indexOf('Old password workspace'))
      expect(client.state.tasks[0]?.completedAfter?.key).toBe(latest.key)
    } else {
      expect(transcript.textContent!.indexOf('Old password workspace')).toBeLessThan(transcript.textContent!.indexOf(latest.text))
      expect(client.state.tasks[0]?.completedAfter).toBeNull()
    }
    expect(client.state.tasksBySession.get(JSON.stringify(['work', 'stored']))?.[0]?.completedAfter).toEqual(client.state.tasks[0]?.completedAfter)
    expect(host.querySelector('.pinned-tasks')).toBeNull()
    expect(host.querySelectorAll('.background-tasks')).toHaveLength(1)
    client.state.messages.push({ key: 'next', role: 'user', text: 'Next unrelated question' })
    await nextTick()
    expect(client.state.tasks[0]?.completedAfter).toEqual(retained === 'tail-anchored' ? latest : null)
    vi.mocked(HermesApi.prototype.history).mockResolvedValueOnce({
      session_id: 'stored', profile: 'work',
      messages: [{ id: 10, role: 'system', content: '[ASYNC DELEGATION BATCH COMPLETE — old-batch]\nHistorical batch notice\n\n--- ✗ TASK 1/1: Old password workspace  (status=unknown) ---\nSaved failure details', display_kind: 'async_delegation_complete', display_metadata: { delegation_id: 'old-batch', failed_count: 1 } }],
      pagination: { returned: 1, offset: 1, limit: 50 },
    })
    client.state.hasOlder = true
    await client.older()
    await nextTick()
    expect(client.state.tasks[0]).toMatchObject({ status: 'unknown', completedAfter: { key: 'row-10' } })
    expect(transcript.textContent!.indexOf('Historical batch notice')).toBeLessThan(transcript.textContent!.indexOf('Old password workspace'))
    expect(transcript.textContent!.indexOf('Old password workspace')).toBeLessThan(transcript.textContent!.indexOf(latest.text))
    expect(transcript.querySelectorAll('.completion-notice')).toHaveLength(1)
    expect(transcript.querySelectorAll('.background-tasks')).toHaveLength(1)
    expect(transcript.querySelector('.background-tasks')?.textContent).toContain('No longer in live roster')
    expect(client.state.tasksBySession.get(JSON.stringify(['work', 'stored']))?.[0]?.completedAfter?.key).toBe('row-10')
    await client.open('another', 'work')
    await client.open('stored', 'work')
    expect(client.state.tasks[0]?.completedAfter?.key).toBe('row-10')
    transport.onEvent({ type: 'subagent.progress', session_id: 'runtime-stored', payload: { subagent_id: 'old-child' } })
    await nextTick()
    expect(client.state.tasks[0]?.completedAfter).toBeUndefined()
    expect(host.querySelector('.pinned-tasks')?.textContent).toContain('Old password workspace')
    expect(host.querySelector('.transcript .background-tasks')).toBeNull()
    transport.onEvent({ type: 'subagent.complete', session_id: 'runtime-stored', payload: { subagent_id: 'old-child', status: 'completed' } })
    await nextTick()
    expect(client.state.tasks[0]?.completedAfter?.key).toBe('row-20')
    expect(host.querySelector('.pinned-tasks')).toBeNull()
    const recoveredTranscript = host.querySelector('.transcript')!
    expect(recoveredTranscript.textContent!.indexOf(latest.text)).toBeLessThan(recoveredTranscript.textContent!.indexOf('Old password workspace'))
    await client.open('another', 'work')
    await client.open('stored', 'work')
    expect(client.state.tasks[0]).toMatchObject({ status: 'completed', completedAfter: { key: 'row-20' } })
    transport.onEvent({ type: 'subagent.progress', session_id: 'runtime-stored', payload: { subagent_id: 'old-child' } })
    await nextTick()
    expect(host.querySelector('.pinned-tasks')).toBeNull()
  })
  it('exposes model and reasoning choices and asks before confirming a guarded model switch', async () => {
    const { host, client } = mountApp()
    Object.assign(client.state, {
      model: 'first', provider: 'configured', reasoning: 'medium',
      modelProviders: [{ slug: 'configured', name: 'Configured', models: ['first', 'second'], capabilities: { first: { reasoning: true, can_disable_reasoning: false } } }],
    })
    const model = vi.spyOn(client, 'chooseModel').mockResolvedValue()
    const reasoning = vi.spyOn(client, 'chooseReasoning').mockResolvedValue()
    await nextTick()
    const modelSelect = host.querySelector<HTMLSelectElement>('[aria-label="Model"]')!
    const reasoningSelect = host.querySelector<HTMLSelectElement>('[aria-label="Reasoning effort"]')!
    expect(modelSelect.value).toBe(JSON.stringify(['configured', 'first']))
    expect(reasoningSelect.querySelector<HTMLOptionElement>('option[value="none"]')?.disabled).toBe(true)
    modelSelect.value = JSON.stringify(['configured', 'second'])
    modelSelect.dispatchEvent(new Event('change', { bubbles: true }))
    expect(model).toHaveBeenCalledWith({ model: 'second', provider: 'configured' })
    reasoningSelect.value = 'high'
    reasoningSelect.dispatchEvent(new Event('change', { bubbles: true }))
    expect(reasoning).toHaveBeenCalledWith('high')
    client.state.modelConfirmation = { model: 'second', provider: 'configured', message: 'This model costs more.' }
    await nextTick()
    expect(host.querySelector('.settings-confirmation')?.textContent).toContain('costs more')
    expect(model).toHaveBeenCalledTimes(1)
    host.querySelector<HTMLButtonElement>('.settings-confirmation button')!.click()
    expect(model).toHaveBeenLastCalledWith(expect.objectContaining({ model: 'second', provider: 'configured' }), true)
    const cancelled = vi.fn(); client.onModelCancelled = cancelled
    host.querySelector<HTMLButtonElement>('.settings-confirmation button:last-child')!.click()
    expect(client.state.modelConfirmation).toBeUndefined()
    expect(cancelled).toHaveBeenCalledOnce()
    client.state.running = true
    await nextTick()
    expect(modelSelect.disabled).toBe(true)
    expect(reasoningSelect.disabled).toBe(true)
  })

  it('keeps search hidden behind the header magnifier and opens matching chats through the switcher', async () => {
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value() { this.open = true } },
      close: { configurable: true, value() { this.open = false; this.dispatchEvent(new Event('close')) } },
    })
    const { host, client } = mountApp()
    const unmount = cleanup
    cleanup = () => { unmount(); Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal'); Reflect.deleteProperty(HTMLDialogElement.prototype, 'close') }
    client.state.sessions = [{ id: 'one', title: 'Deployment notes', profile: 'work' }, { id: 'two', title: 'Garden plans', profile: 'work' }]
    const search = vi.spyOn(client, 'searchConversations').mockImplementation(query => { client.state.searchQuery = query })
    const open = vi.spyOn(client, 'open').mockResolvedValue()
    await nextTick()
    expect(host.querySelector('.sidebar input[type="search"], .chat-search')).toBeNull()
    const searchButton = host.querySelector<HTMLButtonElement>('.heading-search')!
    expect(searchButton.getAttribute('aria-haspopup')).toBe('dialog')
    expect(searchButton.getAttribute('aria-keyshortcuts')).toBe('Meta+K Control+K')
    expect(searchButton.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
    searchButton.focus(); searchButton.click()
    await nextTick()
    const palette = host.querySelector<HTMLDialogElement>('.conversation-switcher')!
    const input = palette.querySelector<HTMLInputElement>('[aria-label="Find a project"]')!
    await vi.waitFor(() => expect(document.activeElement).toBe(input))
    expect(searchButton.getAttribute('aria-expanded')).toBe('true')
    input.value = 'deploy'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(search).toHaveBeenCalledWith('deploy')
    expect([...host.querySelectorAll('.session-title')].map(element => element.textContent)).toEqual(['Deployment notes'])
    palette.querySelector<HTMLElement>('[role="option"]')!.click()
    await nextTick()
    expect(open).toHaveBeenCalledWith('one', 'work')
    expect(palette.open).toBe(false)
    expect(searchButton.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(searchButton)
    expect(search).toHaveBeenLastCalledWith('')
    expect(host.querySelectorAll('.session')).toHaveLength(2)
  })

  it('renders generated tool images inline and preserves previews during streaming updates', async () => {
    const request = vi.spyOn(HermesApi.prototype, 'request').mockResolvedValue({ dataUrl: 'data:image/png;base64,aGVsbG8=' })
    const { host, client } = mountApp()
    client.state.messages = [{ key: 'image-tool', role: 'tool', name: 'image_generate', text: JSON.stringify({ success: true, image: '/home/hermes/images/cat.png' }) }]
    await vi.waitFor(() => expect(host.querySelector('.markdown img')?.getAttribute('src')).toBe('data:image/png;base64,aGVsbG8='))
    expect(host.querySelector<HTMLDetailsElement>('.turn-activity')?.open).toBe(false)
    expect(host.querySelector('.turn-activity img')).toBeNull()
    expect(host.querySelector('.markdown img')?.closest('.turn-activity')).toBeNull()
    client.state.messages.push({ key: 'reply', role: 'assistant', text: 'Here is the image.' })
    await nextTick()
    expect(host.querySelector('.markdown img')).not.toBeNull()
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('renders live MEDIA images and reloads them when the profile changes', async () => {
    const request = vi.spyOn(HermesApi.prototype, 'request').mockResolvedValue({ dataUrl: 'data:image/png;base64,aGVsbG8=' })
    const { host, client } = mountApp()
    client.state.profile = 'work'
    client.state.messages = [{ key: 'media-reply', role: 'assistant', text: 'Here is the chart.\nMEDIA:\n/workspace/chart.png' }]
    await vi.waitFor(() => expect(host.querySelector('.markdown img')).not.toBeNull())
    expect(request).toHaveBeenLastCalledWith('/api/fs/read-data-url?path=%2Fworkspace%2Fchart.png&profile=work')
    client.state.profile = 'personal'
    await vi.waitFor(() => expect(request).toHaveBeenLastCalledWith('/api/fs/read-data-url?path=%2Fworkspace%2Fchart.png&profile=personal'))
    await vi.waitFor(() => expect(host.querySelector('.markdown img')).not.toBeNull())
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('renders file cards in live and stored replies with profile-scoped downloads', async () => {
    const request = vi.spyOn(HermesApi.prototype, 'request')
    const { host, client } = mountApp()
    const text = 'Here is your proof.\nMEDIA:/workspace/proof.pdf'
    client.state.messages = [{ key: 'reply', role: 'assistant', text: 'Here is your proof.' }]
    await nextTick()
    client.state.messages[0]!.text = text
    await nextTick()
    const link = () => host.querySelector<HTMLAnchorElement>('.message.assistant .media-file a')!
    expect(link().getAttribute('href')).toBe('/api/fs/download?path=%2Fworkspace%2Fproof.pdf&profile=work')
    expect(link().download).toBe('proof.pdf')
    expect(link().closest('.turn-activity')).toBeNull()
    expect(host.querySelector('.media-file')?.textContent).toContain('proof.pdf')
    expect(host.querySelector('.message.assistant')?.textContent).not.toContain('MEDIA:')
    client.state.profile = 'personal'
    await nextTick()
    expect(new URL(link().href).searchParams.get('profile')).toBe('personal')
    client.state.messages = historyMessages({ session_id: 'stored', pagination: { offset: 0, limit: 50, returned: 1 }, messages: [{ id: 1, role: 'assistant', content: text }] })
    await nextTick()
    expect(link().download).toBe('proof.pdf')
    expect(link().closest('.turn-activity')).toBeNull()
    expect(new URL(link().href).searchParams.get('profile')).toBe('personal')
    expect(request).not.toHaveBeenCalled()
  })

  it('shows tasks while the main turn is idle and renders task data safely', async () => {
    const { host, client } = mountApp()
    client.state.tasks = [{ key: 'child', goal: 'Check logs <img src=x>', status: 'running', model: 'Hermes model', toolCount: 2, tool: 'terminal' }]
    await nextTick()
    const panel = host.querySelector('[aria-label="Background tasks"]')!
    expect(panel.textContent).toContain('Check logs <img src=x>')
    expect(panel.textContent).toContain('2 tool calls')
    expect(panel.querySelector('img')).toBeNull()
    expect(panel.textContent).toContain('1 active')
    client.state.tasks = [{ key: 'child', goal: 'Check logs', status: 'failed', summary: '<script>danger()</script>' }]
    client.state.messages = [{ key: 'notice', role: 'user', kind: 'async_delegation_complete', text: 'Result evidence', metadata: { display_text: 'Logs checked', task_count: 1, completed_count: 0, failed_count: 1 } }]
    await nextTick()
    const finishedPanel = host.querySelector('.transcript [aria-label="Background tasks"]')!
    expect(host.querySelector('.pinned-tasks')).toBeNull()
    expect(finishedPanel.textContent).toContain('Failed')
    expect(finishedPanel.querySelector('details:not(.task-description)')?.textContent).toContain('<script>danger()</script>')
    expect(finishedPanel.querySelector('script')).toBeNull()
    expect(host.querySelector('.message-author')).toBeNull()
    expect(host.querySelector('.task-result-title')?.textContent).toBe('Logs checked')
    expect(host.querySelector('.task-result')?.textContent).toContain('1 task · 0 completed · 1 failed')
  })

  it('connects and loads conversations after login using the real client startup', async () => {
    vi.stubGlobal('fetch', vi.fn(function (this: unknown, path: string) {
      if (this !== globalThis) throw new TypeError('Illegal invocation')
      let result: unknown
      if (path === '/api/agora/connection') result = { mode: 'local', endpoint: 'https://remote-hermes.test' }
      else if (path === '/api/status') result = { auth_required: true }
      else if (path === '/api/auth/me') result = { display_name: 'Synthetic operator' }
      else if (path.startsWith('/api/sessions?')) result = { sessions: [{ id: 'stored', title: 'Synthetic conversation' }], total: 1 }
      else throw new Error(`Unexpected API request: ${path}`)
      return Promise.resolve(new Response(JSON.stringify(result)))
    }))
    vi.spyOn(Gateway.prototype, 'connect').mockResolvedValue()
    vi.spyOn(Gateway.prototype, 'request').mockResolvedValue({})
    const host = renderApp()
    await vi.waitFor(() => expect(host.querySelector('.session-title')?.textContent).toBe('Synthetic conversation'))
    expect(host.querySelector('.connection-status')).toBeNull()
    host.querySelector<HTMLButtonElement>('[aria-label="Usage"]')!.click(); await nextTick()
    expect(document.querySelector('.usage-identity')?.textContent).toContain('Synthetic operator')
    expect(host.textContent).not.toContain('https://remote-hermes.test')
    expect(host.querySelector('.sign-in-page')).toBeNull()
    expect(host.querySelector('form[action="/auth/logout"]')).toBeNull()
    expect(host.querySelector('.sidebar .provider-quota')).toBeNull()
  })

  it('shows a neutral startup screen until the session check finishes', async () => {
    const { host, client } = mountApp('connecting')
    await nextTick()
    const login = () => host.querySelector<HTMLAnchorElement>('.sign-in-button')
    expect(login()).toBeNull()
    expect(host.querySelector('.sign-in-page')).toBeNull()
    expect(host.querySelector('.startup-page [role="status"]')?.textContent).toContain('Loading…')
    expect(host.querySelector('textarea')).toBeNull()
    expect(host.querySelector('.sidebar')).toBeNull()
    client.state.endpoint = 'https://remote-hermes.test'
    client.state.authRequired = true
    client.state.connection = 'failed'
    client.state.error = 'Synthetic connection failure'
    await nextTick()
    expect(login()?.textContent).toContain('Sign in with Hermes')
    expect(host.querySelector('.sign-in-brand, .sign-in-icon')).toBeNull()
    expect(new URL(login()!.href).searchParams.get('next')).toBe(window.location.pathname + window.location.search)
    expect(host.querySelector('.startup-page')).toBeNull()
    expect(host.textContent).not.toContain('https://remote-hermes.test')
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Synthetic connection failure')
    const retry = vi.spyOn(client, 'connect').mockResolvedValue()
    host.querySelector<HTMLButtonElement>('.sign-in-error button')!.click()
    expect(retry).toHaveBeenCalledOnce()
    expect(host.querySelector('form[action="/auth/logout"]')).toBeNull()
    client.state.identity = 'Synthetic operator'
    await nextTick()
    expect(login()).toBeNull()
    expect(host.querySelector('textarea')).not.toBeNull()
    expect(host.querySelector('form[action="/auth/logout"]')).toBeNull()
    expect(host.querySelector('.sidebar .provider-quota')).toBeNull()
    client.state.connection = 'reconnecting'
    await nextTick()
    expect(host.querySelector('.sign-in-page')).toBeNull()
    client.state.connection = 'expired'
    client.state.identity = ''
    await nextTick()
    expect(login()).not.toBeNull()
    expect(host.querySelector('textarea')).toBeNull()
    expect(host.querySelector('.session-list')).toBeNull()
  })

  it.each([false, true])('cancels touch compatibility mousedown without submitting before click (steering: %s)', async running => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener() {}, removeEventListener() {} })))
    vi.stubGlobal('innerHeight', 844)
    const viewport = Object.assign(new EventTarget(), { height: 844, offsetTop: 0, scale: 1 })
    vi.stubGlobal('visualViewport', viewport)
    const { host, client } = mountApp()
    client.state.running = running
    client.state.draft = 'First line\nSecond line'
    const submit = vi.spyOn(client, running ? 'steer' : 'send').mockResolvedValue()
    const newChat = vi.spyOn(client, 'newChat')
    await nextTick()
    const input = host.querySelector<HTMLTextAreaElement>('#prompt')!
    const button = host.querySelector<HTMLButtonElement>('.composer .send')!
    const mouseDown = (buttonNumber = 0) => {
      const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: buttonNumber })
      button.dispatchEvent(event)
      return event
    }
    input.focus(); await nextTick()
    expect(mouseDown().defaultPrevented).toBe(false)
    vi.stubGlobal('innerHeight', 500)
    viewport.height = 500
    viewport.dispatchEvent(new Event('resize')); await nextTick()
    expect(mouseDown(2).defaultPrevented).toBe(false)
    client.state.uncertain = true
    await nextTick()
    expect(button.disabled).toBe(true)
    expect(mouseDown().defaultPrevented).toBe(false)
    host.querySelector('form.composer')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(input)
    expect(submit).not.toHaveBeenCalled()
    client.state.uncertain = false
    await nextTick()

    const pointerDown = Object.assign(new Event('pointerdown', { bubbles: true, cancelable: true }), { button: 0, isPrimary: true, pointerType: 'touch' })
    button.dispatchEvent(pointerDown)
    button.dispatchEvent(new Event('pointercancel', { bubbles: true }))
    await nextTick()
    expect(submit).not.toHaveBeenCalled()
    expect(client.state.draft).toBe('First line\nSecond line')

    // MouseEvent has no isPrimary; cancellation must work on the compatibility event itself.
    expect(mouseDown().defaultPrevented).toBe(true)
    expect(pointerDown.defaultPrevented).toBe(false)
    expect(submit).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(input)
    button.click()
    expect(submit).toHaveBeenCalledOnce()
    expect(newChat).not.toHaveBeenCalled()
    expect(document.activeElement).not.toBe(input)
    expect(client.state.draft).toBe('First line\nSecond line')
    await nextTick()
    expect(mouseDown().defaultPrevented).toBe(false)
  })

  it.each([false, true])('dismisses the touch keyboard on submission (steering: %s) without refocusing after the reply', async running => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })))
    const { host, client } = mountApp()
    client.state.running = running
    let complete!: () => void
    const submit = vi.spyOn(client, running ? 'steer' : 'send').mockImplementation(() => new Promise<void>(resolve => { complete = resolve }))
    await nextTick()
    const input = host.querySelector<HTMLTextAreaElement>('textarea')!
    const form = host.querySelector<HTMLFormElement>('.composer')!

    input.focus()
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    expect(submit).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(input)

    client.state.draft = 'synthetic question'
    await nextTick()
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    expect(submit).toHaveBeenCalledOnce()
    expect(document.activeElement).not.toBe(input)
    complete()
    await nextTick()
    expect(document.activeElement).not.toBe(input)
  })

  it.each([false, true])('submits exact multiline text only with the touch Send/Steer button (running: %s)', async running => {
    vi.stubGlobal('matchMedia', vi.fn(query => ({ matches: query === '(pointer: coarse)' })))
    const { host, client } = mountApp()
    client.state.running = running
    const submit = vi.spyOn(client, running ? 'steer' : 'send').mockImplementation(async () => {
      expect(client.state.draft).toBe('First line\nSecond line')
    })
    await nextTick()
    const input = host.querySelector<HTMLTextAreaElement>('textarea')!
    expect(input.getAttribute('enterkeyhint')).toBe('enter')
    expect(input.title).toBe('Enter for a new line')
    input.value = 'First line\nSecond line'
    input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertLineBreak' }))
    await nextTick()
    expect(submit).not.toHaveBeenCalled()
    host.querySelector<HTMLButtonElement>('.composer .send')!.click()
    expect(submit).toHaveBeenCalledOnce()
  })

  it.each([false, true])('leaves IME confirmation native (touch: %s)', async touch => {
    vi.stubGlobal('matchMedia', vi.fn(query => ({ matches: touch && query === '(pointer: coarse)' })))
    const { host, client } = mountApp()
    client.state.draft = 'Composing text'
    const send = vi.spyOn(client, 'send').mockResolvedValue()
    await nextTick()
    const enter = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })
    host.querySelector('textarea')!.dispatchEvent(enter)
    expect(enter.defaultPrevented).toBe(false)
    expect(send).not.toHaveBeenCalled()
    expect(client.state.draft).toBe('Composing text')
  })

  it('keeps touch Enter native even when slash suggestions are visible', async () => {
    vi.stubGlobal('matchMedia', vi.fn(query => ({ matches: query === '(pointer: coarse)' })))
    const { host, client } = mountApp()
    vi.spyOn(client, 'commands').mockResolvedValue([{ name: '/help', description: 'Fictional help' }])
    const send = vi.spyOn(client, 'send').mockResolvedValue()
    client.state.draft = '/he'
    await vi.waitFor(() => expect(host.querySelector('[role="option"]')).not.toBeNull())
    const input = host.querySelector('textarea')!
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    input.dispatchEvent(enter)
    expect(enter.defaultPrevented).toBe(false)
    expect(client.state.draft).toBe('/he')
    expect(send).not.toHaveBeenCalled()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    expect(client.state.draft).toBe('/help ')
  })

  it('sends on Enter, preserves Shift+Enter, and steers while running', async () => {
    const { host, client } = mountApp()
    const send = vi.spyOn(client, 'send').mockResolvedValue()
    const steer = vi.spyOn(client, 'steer').mockResolvedValue()
    await nextTick()
    const input = host.querySelector<HTMLTextAreaElement>('textarea')!
    input.value = 'synthetic question'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    const shiftEnter = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true })
    input.dispatchEvent(shiftEnter)
    expect(shiftEnter.defaultPrevented).toBe(false)
    expect(send).not.toHaveBeenCalled()
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    input.dispatchEvent(enter)
    expect(enter.defaultPrevented).toBe(true)
    expect(send).toHaveBeenCalledOnce()
    client.state.sessions = [{ id: 'stored', profile: 'work', title: 'Synthetic conversation' }]
    await nextTick()
    expect(document.activeElement).toBe(input)
    client.state.running = true
    await nextTick()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    expect(send).toHaveBeenCalledOnce()
    expect(steer).toHaveBeenCalledOnce()
    expect(host.querySelector('.send')?.getAttribute('aria-label')).toBe('Steer')
    expect(host.textContent).toContain('Stop')
  })

  it('keeps a reader at their scroll position and offers a jump to latest', async () => {
    const { host, client } = mountApp()
    await nextTick()
    const transcript = host.querySelector<HTMLElement>('.transcript')!
    Object.defineProperties(transcript, { scrollHeight: { configurable: true, value: 1500 }, clientHeight: { value: 400 } })
    transcript.scrollTop = 200
    transcript.dispatchEvent(new Event('scroll'))
    client.state.messages.push({ key: 'row-1', role: 'assistant', text: 'new answer' })
    await nextTick()
    expect(transcript.scrollTop).toBe(200)
    const jump = host.querySelector<HTMLButtonElement>('.jump-latest')!
    expect(jump.textContent).toContain('Latest messages')
    jump.click()
    await nextTick()
    expect(transcript.scrollTop).toBe(1500)
  })
})